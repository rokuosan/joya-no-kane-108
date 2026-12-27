// 唯一の「つなぎ役」（SPEC §5）
//
// DOM 取得、イベント配線、state.js の関数を呼ぶ、particles / audio を起動、
// localStorage（実 Storage）の読み書き、done 検知時の履歴追加、ミュート状態の永続化。
// 依存方向: main.js → {state.js, particles.js, audio.js} の一方向のみ。

import {
  TOTAL,
  RUN_KEY,
  createInitialRun,
  startRinging,
  strike,
  remaining,
  serializeRun,
  parseRun,
  appendHistory,
  loadMuted,
  saveMuted,
} from './state.js';
import { createPetalField } from './particles.js';
import {
  playStrike,
  setMuted as setAudioMuted,
  isMuted,
  unlock as unlockAudio,
} from './audio.js';

const $ = (id) => document.getElementById(id);

const phases = {
  intro: $('phase-intro'),
  ringing: $('phase-ringing'),
  done: $('phase-done'),
};
const bell = $('bell');
const statusEl = $('status');
const srStatusEl = $('sr-status');
const lanternsEl = $('lanterns');
const startBtn = $('start');
const restartBtn = $('restart');
const muteBtn = $('mute-toggle');

// prefers-reduced-motion 判定（SPEC §4.3）
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// 花びら
const petals = createPetalField($('petals'), { reducedMotion });

// 煩悩の灯グリッド（108個）
const lanternEls = [];
for (let i = 0; i < TOTAL; i++) {
  const el = document.createElement('span');
  el.className = 'lantern';
  lanternsEl.appendChild(el);
  lanternEls.push(el);
}

// --- run の読み書き（localStorage は try/catch、SPEC §3.5） ---

function loadRun() {
  try {
    const raw = window.localStorage.getItem(RUN_KEY);
    if (raw != null) {
      const parsed = parseRun(raw);
      if (parsed != null) return parsed;
    }
  } catch {
    // Storage 不可なら intro にフォールバック
  }
  return createInitialRun();
}

function saveRun() {
  try {
    window.localStorage.setItem(RUN_KEY, serializeRun(run));
  } catch {
    // Storage 不可でも動作は続行
  }
}

let run = loadRun();

// --- 描画 ---

function showPhase(phase) {
  for (const [name, el] of Object.entries(phases)) {
    el.classList.toggle('is-active', name === phase);
  }
}

function render() {
  showPhase(run.phase);
  // 灯はフェーズによらず strikes に基づいて更新（done 遷移でも108番目の灯を消す）
  for (let i = 0; i < lanternEls.length; i++) {
    lanternEls[i].classList.toggle('out', i < run.strikes);
  }
  if (run.phase === 'ringing') {
    const left = remaining(run);
    statusEl.textContent = `残り ${left} 回`;
    bell.setAttribute('aria-label', `鐘を鳴らす（残り ${left} 回）`);
    srStatusEl.textContent = `残り ${left} 回`;
  } else if (run.phase === 'done') {
    srStatusEl.textContent = '完走しました';
  } else {
    srStatusEl.textContent = '';
  }
}

// --- 鐘を鳴らす ---

function ringBell() {
  // ripple リスタート（クラス除去 → reflow → 再付与）
  bell.classList.remove('ring');
  void bell.offsetWidth;
  bell.classList.add('ring');
  // 鐘の中心から花びらを生成
  const rect = bell.getBoundingClientRect();
  petals.spawn(rect.left + rect.width / 2, rect.top + rect.height / 2);
}

function doStrike() {
  if (run.phase !== 'ringing') return;
  const before = run;
  run = strike(run, Date.now());
  // strike() のガード発動時（例: 既に done）は保存・描画・ripple などの副作用をスキップ
  if (run === before) return;
  playStrike(); // 鐘の音（ミュート中・AudioContext 不可時は無音）
  saveRun();
  render();
  ringBell();
  // ライブ遷移時のみ履歴に追加（SPEC §3.6 の二重追加ガード）
  if (run.phase === 'done' && before.phase === 'ringing') {
    try {
      appendHistory(window.localStorage, {
        finishedAt: run.finishedAt,
        durationMs: run.finishedAt - run.startedAt,
        strikes: run.strikes,
        wish: run.wish,
      });
    } catch {
      // Storage 不可でも完走表示は続行
    }
    // done フェーズの主要操作へ focus を移す（非表示の #bell に残らないように）
    restartBtn.focus();
  }
}

function beginRinging() {
  run = startRinging(run, null, Date.now());
  saveRun();
  render();
  bell.focus(); // ringing 突入時はスペースキーですぐ鳴らせる（SPEC §4.1）
}

function restart() {
  run = createInitialRun();
  saveRun();
  render();
  // 非表示になる #restart から intro の主要操作へ focus を移す
  startBtn.focus();
}

// --- イベント配線 ---

startBtn.addEventListener('click', beginRinging);
restartBtn.addEventListener('click', restart);
bell.addEventListener('click', doStrike);

// --- ミュート（SPEC §4.2: 永続化は main.js の責務、audio.js は gain のみ操作） ---
// ミュート状態の単一情報源は audio.js の isMuted()。main.js は永続化とボタン表示のみ担う。

function renderMuteButton() {
  muteBtn.textContent = isMuted() ? '音: オフ' : '音: オン';
}

let initialMuted = false;
try {
  initialMuted = loadMuted(window.localStorage);
} catch {
  // window.localStorage のプロパティアクセス自体が失敗し得る（SPEC §3.5）
  initialMuted = false;
}
setAudioMuted(initialMuted);
renderMuteButton();

muteBtn.addEventListener('click', () => {
  unlockAudio(); // ジェスチャ内で AudioContext を生成・resume する
  const next = !isMuted();
  setAudioMuted(next);
  try {
    saveMuted(window.localStorage, next);
  } catch {
    // Storage 不可でも動作は続行
  }
  renderMuteButton();
});

// スペースキー（SPEC §4.1）:
// document レベルで処理。操作可能要素上の場合はネイティブ挙動に委譲する。
document.addEventListener('keydown', (event) => {
  if (event.key !== ' ') return;
  if (run.phase !== 'ringing') return;
  const target = event.target;
  if (target instanceof HTMLElement) {
    const tag = target.tagName;
    const interactive =
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'BUTTON' ||
      tag === 'SELECT' ||
      tag === 'A' ||
      target.isContentEditable;
    if (interactive) return; // ネイティブ挙動（button なら click 発火）に任せる
  }
  event.preventDefault(); // ページスクロール防止
  doStrike();
});

render();