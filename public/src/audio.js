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
let noiseBuffer = null;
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
    masterGain.connect(compressor);
    compressor.connect(ctx.destination);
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

/**  endTime を超えた voice を除去する（lazy pruning）。 */
function pruneVoices(c) {
  const now = c.currentTime;
  voices = voices.filter((voice) => voice.endTime > now);
}

function createVoice(c) {
  const now = c.currentTime;
  const oscillators = [];
  const gains = [];
  let endTime = now;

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

  for (const [ratio, amplitude, decay] of PARTIALS) {
    const freq = F0 * ratio;
    if (ratio === 0.5) {
      // hum: ±0.3% デチューンの2オシレータでうねりを出す
      addOsc(freq * (1 + HUM_DETUNE), amplitude, decay);
      addOsc(freq * (1 - HUM_DETUNE), amplitude, decay);
    } else {
      addOsc(freq, amplitude, decay);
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
  noiseGain.gain.setValueAtTime(NOISE_AMPLITUDE, now);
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

/** 鐘を1回鳴らす。ミュート中・AudioContext 不可時は無音（例外にしない）。 */
export function playStrike() {
  if (muted) return;
  const c = resumeContext();
  if (c == null) return;
  try {
    pruneVoices(c);
    while (voices.length >= MAX_VOICES) {
      const oldest = voices.shift();
      stopVoice(oldest, c);
    }
    const voice = createVoice(c);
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
  }
}

export function isMuted() {
  return muted;
}