// 除夜の鐘 108 — Web Audio 鐘合成（SPEC §4.2）
//
// - AudioContext は最初のユーザージェスチャ（鐘のクリック、またはミュートトグル）で生成・resume する
// - state.js を参照しない。playStrike() / setMuted() / isMuted() / unlock() の最小APIのみ公開
// - ミュートの永続化（MUTED_KEY）は main.js の責務。ここでは gain とメモリ上の状態のみ操作する
// - AudioContext 生成失敗時は console.warn のみ。音なしでもアプリは完全動作する（SPEC §7）

const F0 = 105; // 基音（Hz）。梵鐘の低い響きを想定
const MASTER_GAIN = 0.8;
const MAX_VOICES = 6; // 同時発音上限（超過時は最古を steal）
const ATTACK = 0.005; // 5ms
const NOISE_DECAY = 0.05; // 打撃ノイズの減衰
const NOISE_AMPLITUDE = 0.25; // 打撃ノイズの振幅（聴感調整値。spec に数値指定なし）
const HUM_DETUNE = 0.003; // ±0.3%
// 打ごとの変化（単調さの解消: 毎回同じ音にしない）
const STRIKE_DETUNE = 0.02; // 打ごとに ±2% デチューン
const STRIKE_VOL_MIN = 0.85; // 打ごとの音量ばらつき
const STRIKE_VOL_MAX = 1.1;
// 残響（合成インパルスの ConvolverNode。外部アセット禁止）
const REVERB_DECAY = 1.8; // インパルス長（秒）
const WET_GAIN = 0.25; // 残響の_mix_ 量

// 部分振動: [周波数倍率, 振幅, 減衰（秒）]
const PARTIALS = [
  [0.5, 0.5, 8.0], // うねり（hum）: 2オシレータで生成
  [1.0, 1.0, 6.0], // 基音（tonic）
  [1.2, 0.6, 4.0], // 短3度
  [1.5, 0.4, 3.0], // 5度
  [2.0, 0.5, 2.5], // オクターブ
  [2.5, 0.25, 2.0], // 上位
  [3.0, 0.3, 1.5], // 上位
];

let ctx = null;
let masterGain = null;
let compressor = null;
let convolver = null;
let wetGain = null;
let noiseBuffer = null;
let impulseBuffer = null;
let voices = []; // { gains, oscillators, noise, endTime }
let muted = false;

function ensureContext() {
  if (ctx !== null) return ctx;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (AudioContextClass == null) return null;
  try {
    ctx = new AudioContextClass();
    masterGain = ctx.createGain();
    masterGain.gain.value = muted ? 0 : MASTER_GAIN;
    compressor = ctx.createDynamicsCompressor();
    // dry: masterGain → compressor → destination（残響の失敗が音の生死を決めない）
    masterGain.connect(compressor);
    compressor.connect(ctx.destination);
    // 残響: masterGain の一部を合成インパルスの ConvolverNode へ回し、wet で compressor へ。
    // 失敗時は dry のみで続行（残響は装飾であり、全音消失にしない）
    try {
      convolver = ctx.createConvolver();
      convolver.buffer = getImpulse(ctx);
      wetGain = ctx.createGain();
      wetGain.gain.value = WET_GAIN;
      masterGain.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(compressor);
    } catch (err) {
      console.warn('残響の生成に失敗しました（残響なしで続行します）', err);
      convolver = null;
      wetGain = null;
    }
  } catch (err) {
    console.warn('AudioContext の生成に失敗しました（音なしで続行します）', err);
    // 生成済みの context があれば閉じるを試みる（稀な edge case）
    if (ctx != null) {
      try {
        // close() は Promise を返すため拒否も捕捉する（unhandled rejection 防止）
        ctx.close().catch(() => {});
      } catch {
        // ignore
      }
    }
    ctx = null;
  }
  return ctx;
}

function resumeContext() {
  const c = ensureContext();
  if (c != null && c.state === 'suspended') {
    // resume 失敗を握りつぶさない（SPEC §7）: 鐘のクリック直後の拒否は無音の原因になる
    c.resume().catch((err) => {
      console.warn('AudioContext の resume に失敗しました（無音で続行します）', err);
    });
  }
  return c;
}

function getNoiseBuffer(c) {
  if (noiseBuffer == null) {
    const length = Math.floor(c.sampleRate * NOISE_DECAY);
    noiseBuffer = c.createBuffer(1, length, c.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  }
  return noiseBuffer;
}

/** 残響用の合成インパルス（べき乗減衰する白色ノイズ）。キャッシュする。 */
function getImpulse(c) {
  if (impulseBuffer == null) {
    const length = Math.floor(c.sampleRate * REVERB_DECAY);
    impulseBuffer = c.createBuffer(2, length, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulseBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.5);
      }
    }
  }
  return impulseBuffer;
}

/**  endTime を超えた voice を除去する（lazy pruning）。 */
function pruneVoices(c) {
  const now = c.currentTime;
  voices = voices.filter((voice) => voice.endTime > now);
}

function createVoice(c, detune, vol, { resonance = 0, special = false } = {}) {
  const now = c.currentTime;
  const oscillators = [];
  const gains = [];
  let endTime = now;

  // 特別打はより低く長く響かせる。共鳴が高いほど部分振動を追加して豊かにする
  const f0 = F0 * (special ? 0.88 : 1);
  const decayScale = special ? 1.5 : 1;
  const partials =
    resonance >= 0.5
      ? PARTIALS.concat([
          [3.5, 0.2, 1.2],
          [4.0, 0.15, 1.0],
        ])
      : PARTIALS;
  const amp = vol * (1 + resonance * 0.15);

  const addOsc = (freq, amplitude, decay) => {
    const osc = c.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(amplitude, now + ATTACK);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + ATTACK + decay);
    osc.connect(gain);
    gain.connect(masterGain);
    osc.start(now);
    osc.stop(now + ATTACK + decay + 0.05);
    oscillators.push(osc);
    gains.push(gain);
    endTime = Math.max(endTime, now + ATTACK + decay);
  };

  for (const [ratio, amplitude, decay] of partials) {
    const freq = f0 * ratio * detune;
    if (ratio === 0.5) {
      // hum: ±0.3% デチューンの2オシレータでうねりを出す
      addOsc(freq * (1 + HUM_DETUNE), amplitude * amp, decay * decayScale);
      addOsc(freq * (1 - HUM_DETUNE), amplitude * amp, decay * decayScale);
    } else {
      addOsc(freq, amplitude * amp, decay * decayScale);
    }
  }

  // 打撃ノイズ: 白色ノイズ → bandpass(2kHz, Q≈1) → 50ms 指数減衰
  const noise = c.createBufferSource();
  noise.buffer = getNoiseBuffer(c);
  const filter = c.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 2000;
  filter.Q.value = 1;
  const noiseGain = c.createGain();
  noiseGain.gain.setValueAtTime(NOISE_AMPLITUDE * vol, now);
  noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + NOISE_DECAY);
  noise.connect(filter);
  filter.connect(noiseGain);
  noiseGain.connect(masterGain);
  noise.start(now);
  noise.stop(now + NOISE_DECAY + 0.01);
  gains.push(noiseGain);

  return { gains, oscillators, noise, endTime };
}

/**
 * 最古の voice をフェードアウトして停止する（voice steal）。
 * spec は「停止」だが、クリックノイズ防止のため 50ms のフェードを挟む（spec にない挙動ではあるが意図的な改善）。
 */
function stopVoice(voice, c) {
  const now = c.currentTime;
  const fade = 0.05;
  for (const gain of voice.gains) {
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + fade);
    } catch {
      // 既に停止済みの場合は無視
    }
  }
  for (const osc of voice.oscillators) {
    try {
      osc.stop(now + fade + 0.01);
    } catch {
      // 既に停止済みの場合は無視
    }
  }
  try {
    voice.noise.stop(now + fade + 0.01);
  } catch {
    // 既に停止済みの場合は無視
  }
}

/**
 * ユーザージェスチャ内で呼ぶ: AudioContext を生成・resume する。
 * ミュートトグル側からも呼ぶ（SPEC §4.2）。
 */
export function unlock() {
  resumeContext();
}

/** 鐘を1回鳴らす。resonance（0..1、共鳴）と special（特別打）で音色が変わる。ミュート中・AudioContext 不可時は無音。 */
export function playStrike(resonance = 0, special = false) {
  if (muted) return;
  const c = resumeContext();
  if (c == null) return;
  try {
    pruneVoices(c);
    while (voices.length >= MAX_VOICES) {
      const oldest = voices.shift();
      stopVoice(oldest, c);
    }
    // 打ごとにデチューンと音量を変える（毎回同じ音にしない）
    const detune = 1 + (Math.random() * 2 - 1) * STRIKE_DETUNE;
    const vol = STRIKE_VOL_MIN + Math.random() * (STRIKE_VOL_MAX - STRIKE_VOL_MIN);
    const voice = createVoice(c, detune, vol, { resonance, special });
    voices.push(voice);
  } catch (err) {
    console.warn('鐘の音の再生に失敗しました（無音で続行します）', err);
  }
}

/** masterGain とメモリ上の状態のみ操作する。永続化は main.js の責務。 */
export function setMuted(value) {
  muted = Boolean(value);
  if (ctx != null && masterGain != null) {
    const now = ctx.currentTime;
    try {
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(muted ? 0 : MASTER_GAIN, now);
    } catch {
      // ignore
    }
    // mute 時は残響テールも即座に黙らせる（wet を 50ms ramp で切断。クリック防止）
    if (wetGain != null) {
      try {
        wetGain.gain.cancelScheduledValues(now);
        wetGain.gain.setValueAtTime(wetGain.gain.value, now);
        wetGain.gain.linearRampToValueAtTime(muted ? 0 : WET_GAIN, now + 0.05);
      } catch {
        // ignore
      }
    }
  }
}

export function isMuted() {
  return muted;
}