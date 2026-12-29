// 唯一の「つなぎ役」（SPEC §5）
//
// DOM 取得、イベント配線、state.js の関数を呼ぶ、particles / audio を起動、
// localStorage（実 Storage）の読み書き、done 検知時の履歴追加、ミュート状態の永続化。
// 依存方向: main.js → {state.js, particles.js, audio.js, kleshas.js} の一方向のみ。

import {
  TOTAL,
  RUN_KEY,
  TARGET_ISO,
  createInitialRun,
  startRinging,
  strike,
  remaining,
  serializeRun,
  parseRun,
  appendHistory,
  loadHistory,
  loadMuted,
  saveMuted,
  formatDuration,
  buildShareText,
  countdownParts,
  formatCountdown,
} from './state.js';
import { createPetalField } from './particles.js';
import { kleshaAt } from './kleshas.js';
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
const countdownEl = $('countdown');
const wishInput = $('wish');
const doneDurationEl = $('done-duration');
const doneWishEl = $('done-wish');
const shareBtn = $('share');
const kleshaFloatEl = $('klesha-float');
const doneKleshaEl = $('done-klesha');
const doneTitleEl = $('done-title');
const resonanceEl = $('resonance');
const ledgerBtn = $('ledger-toggle');
const ledgerPanel = $('ledger');
const ledgerList = $('ledger-list');
const shareStatusEl = $('share-status');
const shareFallbackEl = $('share-fallback');
const introHistoryEl = $('intro-history');
const introHistoryListEl = $('intro-history-list');
const doneHistoryEl = $('done-history');
const doneHistoryListEl = $('done-history-list');

// prefers-reduced-motion 判定（SPEC §4.3）
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// 履歴の表示件数（SPEC §4.7。state.js の HISTORY_LIMIT=20 とは別概念）
const DISPLAY_HISTORY_LIMIT = 5;

// clipboard.writeText の待ち時間上限。ユーザー活性が無い環境（合成クリック等）で
// Promise が解決しないケースに備え、タイムアウトしたらフォールバックへ合流する。
const CLIPBOARD_TIMEOUT_MS = 1000;

// マイルストーン（鐘が脈動する打数）: TOTAL の 25% / 50% / 75%。単調さを緩和する演出の目印
const MILESTONE_STRIKES = new Set([TOTAL / 4, TOTAL / 2, (TOTAL * 3) / 4]);

// 共鳴（flow）: 一定間隔で鳴らすと溜まり、乱れると減る。ボーナスのみで罰はなし
const RES_MAX = 5;
const RESONANCE_MIN_MS = 900;
const RESONANCE_MAX_MS = 3000;
// 特別打（surprise）: SPECIAL_EVERY の倍数の打は深い鐘＋祝福の語
const SPECIAL_EVERY = 13;
const BLESSINGS = [
  '静けさが満ちる',
  '光が差し込む',
  '呼吸が深まる',
  '心がほどける',
  '朝近い',
];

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

// 解放演出フラグ: ライブの done 遷移時のみ true になる（renderDoneCard が消費）。
// リロード復元時は false なので演出なしの即時表示になる（SPEC §4.4）。
let pendingReleaseAnimation = false;
// 共鳴と特別打の状態
let resonance = 0;
let lastStrikeAt = 0;
let ledgerOpen = false;

// --- 描画 ---

function showPhase(phase) {
  for (const [name, el] of Object.entries(phases)) {
    el.classList.toggle('is-active', name === phase);
  }
}

function render() {
  showPhase(run.phase);
  // 夜→夜明けの進行（0=深夜 1=夜明け）。背景・星・日の出に反映される
  document.documentElement.style.setProperty(
    '--progress',
    String(run.strikes / TOTAL),
  );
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
    // 108打目も「最後の一手放し」として意味を持たせる
    srStatusEl.textContent = `「${kleshaAt(run.strikes)}」を手放した。完走しました`;
    renderDoneCard();
  } else {
    srStatusEl.textContent = '';
    renderHistory();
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
  const nowMs = Date.now();
  run = strike(run, nowMs);
  // strike() のガード発動時（例: 既に done）は保存・描画・ripple などの副作用をスキップ
  if (run === before) return;
  const justFinished = run.phase === 'done' && before.phase === 'ringing';
  // 共鳴: 一定間隔で鳴らすと溜まり、乱れると減る（連打を「演奏」に変える）
  const interval = nowMs - lastStrikeAt;
  lastStrikeAt = nowMs;
  if (run.strikes === 1) {
    resonance = 1;
  } else if (interval >= RESONANCE_MIN_MS && interval <= RESONANCE_MAX_MS) {
    resonance = Math.min(resonance + 1, RES_MAX);
  } else {
    resonance = Math.max(resonance - 2, 0);
  }
  const special = run.strikes % SPECIAL_EVERY === 0;
  // 鐘の音（ミュート中・AudioContext 不可時は無音）
  playStrike(resonance / RES_MAX, special);
  resonanceEl.style.width = `${(resonance / RES_MAX) * 100}%`;
  saveRun();
  // ライブ遷移時のみ履歴に追加（SPEC §3.6 の二重追加ガード）。
  // render の前に行うことで、完走カードの履歴に今件の完走が含まれるようにする
  if (justFinished) {
    pendingReleaseAnimation = true;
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
  }
  render();
  // ライブ打のみ sr-status に「どの煩悩を手放したか」を載せる（復元時は render の counter のみ）
  if (run.phase === 'ringing') {
    srStatusEl.textContent = `「${kleshaAt(run.strikes)}」を手放した。残り ${remaining(run)} 回`;
  }
  ringBell();
  // マイルストーン（27/54/81回）で鐘を金色に脈動させ、単調さを緩和する
  if (MILESTONE_STRIKES.has(run.strikes)) {
    bell.classList.remove('milestone');
    void bell.offsetWidth;
    bell.classList.add('milestone');
  }
  // 手放した煩悩の語（特別打は祝福の語）を一瞬浮かべる（reduced-motion 時はスキップ。意味は sr-status に残る）
  if (!reducedMotion) {
    kleshaFloatEl.textContent = special
      ? BLESSINGS[(run.strikes / SPECIAL_EVERY) % BLESSINGS.length]
      : `「${kleshaAt(run.strikes)}」を手放した`;
    kleshaFloatEl.classList.remove('show');
    void kleshaFloatEl.offsetWidth;
    kleshaFloatEl.classList.add('show');
  }
  if (ledgerOpen) renderLedger();
  if (justFinished) {
    // done 遷移時は focus を「ボタンではない見出し」へ移す。#restart に移すと
    // スペース連打の次のキー入力が restart ボタンを発火させ、結果を見ないうちに
    // メニューへ戻ってしまうため。
    doneTitleEl.focus();
  }
}

function beginRinging() {
  // 願いは startRinging で正規化される（trim・100字切り詰め・空なら null）
  run = startRinging(run, wishInput.value, Date.now());
  saveRun();
  render();
  bell.focus(); // ringing 突入時はスペースキーですぐ鳴らせる（SPEC §4.1）
}

function restart() {
  run = createInitialRun();
  saveRun();
  wishInput.value = ''; // fresh な intro では前回の願いをクリアする
  kleshaFloatEl.textContent = '';
  kleshaFloatEl.classList.remove('show');
  resonance = 0;
  lastStrikeAt = 0;
  resonanceEl.style.width = '0%';
  // 帳面状態もリセット（前 run の一覧が stale 表示になるのを防ぐ）
  ledgerOpen = false;
  ledgerPanel.hidden = true;
  ledgerBtn.textContent = '帳面を開く';
  ledgerBtn.setAttribute('aria-expanded', 'false');
  ledgerList.textContent = '';
  render();
  // 非表示になる #restart から intro の主要操作へ focus を移す
  startBtn.focus();
}

// --- 完走カード・履歴・シェア（SPEC §4.4〜4.8） ---

function renderDoneCard() {
  // 解放演出はライブの done 遷移時のみ再生（SPEC §4.4）。リロード復元時は false。
  const animate = !reducedMotion && pendingReleaseAnimation;
  pendingReleaseAnimation = false;
  doneDurationEl.textContent = formatDuration(run.finishedAt - run.startedAt);
  doneKleshaEl.textContent =
    run.strikes > 0 ? `最後に手放したもの: 『${kleshaAt(run.strikes)}』` : '';
  doneKleshaEl.hidden = run.strikes <= 0;
  if (run.wish) {
    doneWishEl.textContent = run.wish;
    doneWishEl.hidden = false;
    if (animate) {
      doneWishEl.classList.remove('release');
      void doneWishEl.offsetWidth;
      doneWishEl.classList.add('release');
    }
  } else {
    doneWishEl.hidden = true;
    doneWishEl.classList.remove('release');
  }
  renderHistory();
}

function renderHistory() {
  let history = [];
  try {
    history = loadHistory(window.localStorage);
  } catch {
    history = [];
  }
  const recent = history.slice(0, DISPLAY_HISTORY_LIMIT);
  for (const [listEl, wrapEl] of [
    [introHistoryListEl, introHistoryEl],
    [doneHistoryListEl, doneHistoryEl],
  ]) {
    listEl.textContent = '';
    if (recent.length === 0) {
      wrapEl.hidden = true;
      continue;
    }
    wrapEl.hidden = false;
    for (const record of recent) {
      const li = document.createElement('li');
      const date = new Date(record.finishedAt).toLocaleString('ja-JP');
      const wishMark = record.wish ? '（願いあり）' : '';
      li.textContent = `${date} ・ ${formatDuration(record.durationMs)}${wishMark}`;
      listEl.appendChild(li);
    }
  }
}

async function copyShareText() {
  const text = buildShareText(run);
  let ok = false;
  // 主経路: clipboard API（SPEC §4.8）。1秒のタイムアウトを被せる（ハング対策）
  if (navigator.clipboard != null && navigator.clipboard.writeText != null) {
    let timer;
    try {
      await Promise.race([
        navigator.clipboard.writeText(text),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('clipboard timeout')), CLIPBOARD_TIMEOUT_MS);
        }),
      ]);
      ok = true;
    } catch {
      ok = false;
    } finally {
      clearTimeout(timer); // writeText が先に解決した場合もタイマーを解除（無害だが意図を明示）
    }
  }
  // フォールバック1: textarea + execCommand
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'absolute';
      ta.style.left = '-9999px';
      ta.style.top = '0'; // select() 時のページスクロール防止
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {
      ok = false;
    }
  }
  // フォールバック2: 読み取り専用欄を表示して手動コピーを案内
  if (!ok) {
    shareFallbackEl.value = text;
    shareFallbackEl.hidden = false;
    shareStatusEl.textContent =
      'コピーできませんでした。下の欄から手動でコピーしてください。';
    return;
  }
  shareFallbackEl.hidden = true;
  shareStatusEl.textContent = 'コピーしました';
}

// --- イベント配線 ---

startBtn.addEventListener('click', beginRinging);
restartBtn.addEventListener('click', restart);
bell.addEventListener('click', doStrike);
shareBtn.addEventListener('click', copyShareText);

// --- 帳面（手放した煩悩の名称を振り返る・収集） ---

function renderLedger() {
  ledgerList.textContent = '';
  for (let n = 1; n <= run.strikes; n++) {
    const li = document.createElement('li');
    li.textContent = `${n}. ${kleshaAt(n)}`;
    ledgerList.appendChild(li);
  }
}

ledgerBtn.addEventListener('click', () => {
  ledgerOpen = !ledgerOpen;
  ledgerPanel.hidden = !ledgerOpen;
  ledgerBtn.textContent = ledgerOpen ? '帳面を閉じる' : '帳面を開く';
  ledgerBtn.setAttribute('aria-expanded', String(ledgerOpen));
  if (ledgerOpen) renderLedger();
});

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

// --- 新年カウントダウン（SPEC §4.6） ---

let countdownTimer = null;
function updateCountdown() {
  const parts = countdownParts(Date.now(), TARGET_ISO);
  countdownEl.textContent = formatCountdown(parts);
  if (parts.done && countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  return parts;
}
if (!updateCountdown().done) {
  countdownTimer = setInterval(updateCountdown, 1000);
}

render();
