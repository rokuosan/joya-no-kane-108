// 除夜の鐘 108 — 状態機械の純粋関数
//
// DOM / Web Audio / localStorage 実体に触れない。
// Storage 相当のオブジェクト（getItem / setItem / removeItem を持つもの）を引数で受け取る。
// 詳細は docs/SPEC.md §3 参照。

export const TOTAL = 108;
export const TARGET_ISO = '2027-01-01T00:00:00+09:00'; // 新年の時点（固定オフセット）
export const HISTORY_KEY = 'joya108:history:v1';
export const RUN_KEY = 'joya108:run:v1';
export const MUTED_KEY = 'joya108:muted:v1';
export const HISTORY_LIMIT = 20;
export const WISH_MAX_LENGTH = 100;

const PHASES = ['intro', 'ringing', 'done'];

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1000;

/** 初期 run（intro フェーズ）を返す。 */
export function createInitialRun() {
  return {
    phase: 'intro',
    strikes: 0,
    wish: null,
    startedAt: null,
    finishedAt: null,
  };
}

function normalizeWish(wish) {
  if (typeof wish !== 'string') return null;
  const trimmed = wish.trim();
  if (trimmed === '') return null;
  return trimmed.slice(0, WISH_MAX_LENGTH);
}

/**
 * intro → ringing への遷移。
 * `phase !== 'intro'` の run に対する呼び出しは現在の run をそのまま返す（ガード）。
 */
export function startRinging(run, wish, now) {
  if (run.phase !== 'intro') return run;
  return { ...run, phase: 'ringing', startedAt: now, wish: normalizeWish(wish) };
}

/**
 * 鐘を1回鳴らす。strikes + 1。
 * `phase !== 'ringing'` または `strikes >= TOTAL` の run では現在の run をそのまま返す（冪等・ガード）。
 * strikes が TOTAL になった瞬間に done 遷移し finishedAt を設定する。
 */
export function strike(run, now) {
  if (run.phase !== 'ringing' || run.strikes >= TOTAL) return run;
  const strikes = run.strikes + 1;
  if (strikes === TOTAL) {
    return { ...run, strikes, phase: 'done', finishedAt: now };
  }
  return { ...run, strikes };
}

/** 残り回数（0 未満にならない）。 */
export function remaining(run) {
  return Math.max(0, TOTAL - run.strikes);
}

/** "45秒" / "12分34秒" / "1時間2分3秒" 形式。ms < 1000 なら "0秒"。 */
export function formatDuration(ms) {
  if (ms < MS_PER_SECOND) return '0秒';
  const totalSeconds = Math.floor(ms / MS_PER_SECOND);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) return `${hours}時間${minutes}分${seconds}秒`;
  if (totalMinutes > 0) return `${totalMinutes}分${seconds}秒`;
  return `${seconds}秒`;
}

/** シェア用テキストを組み立てる（SPEC §3.4）。wish がある場合のみ「手放したもの」行を挟む。 */
export function buildShareText(run) {
  const durationMs =
    run.finishedAt != null && run.startedAt != null
      ? run.finishedAt - run.startedAt
      : 0;
  const lines = [
    '除夜の鐘 108',
    `${TOTAL}回の鐘を鳴らし、${TOTAL}の煩悩を消しました。`,
    `かかった時間: ${formatDuration(durationMs)}`,
  ];
  if (run.wish) {
    lines.push(`手放したもの: ${run.wish}`);
  }
  lines.push('#除夜の鐘108');
  return lines.join('\n');
}

/** 目標までの残り時間を分解する。nowMs >= target なら done: true と全部 0。 */
export function countdownParts(nowMs, targetIso) {
  const target = Date.parse(targetIso);
  const diff = target - nowMs;
  if (diff <= 0) {
    return { days: 0, hours: 0, minutes: 0, seconds: 0, done: true };
  }
  return {
    days: Math.floor(diff / MS_PER_DAY),
    hours: Math.floor((diff % MS_PER_DAY) / MS_PER_HOUR),
    minutes: Math.floor((diff % MS_PER_HOUR) / MS_PER_MINUTE),
    seconds: Math.floor((diff % MS_PER_MINUTE) / MS_PER_SECOND),
    done: false,
  };
}

/** "123日 04:56:07" 形式。done なら "明けました"。 */
export function formatCountdown(parts) {
  if (parts.done) return '明けました';
  const pad = (n) => String(n).padStart(2, '0');
  return `${parts.days}日 ${pad(parts.hours)}:${pad(parts.minutes)}:${pad(parts.seconds)}`;
}

/** run を JSON 文字列にする。 */
export function serializeRun(run) {
  return JSON.stringify(run);
}

/**
 * JSON 文字列から run を復元する。
 * 不正 JSON・スキーマ不一致・strikes 範囲外なら null を返す（呼び出し側が intro にフォールバック）。
 */
export function parseRun(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  if (!PHASES.includes(data.phase)) return null;
  if (!Number.isInteger(data.strikes) || data.strikes < 0 || data.strikes > TOTAL) return null;
  if (data.wish !== null && typeof data.wish !== 'string') return null;
  if (data.startedAt !== null && typeof data.startedAt !== 'number') return null;
  if (data.finishedAt !== null && typeof data.finishedAt !== 'number') return null;
  // phase とフィールドの整合性（不整合な状態はスキーマ不一致として扱う）
  if (data.phase === 'intro' && data.strikes !== 0) return null;
  if (data.phase === 'ringing' && (data.strikes >= TOTAL || data.startedAt === null)) return null;
  if (data.phase === 'done' && (data.startedAt === null || data.finishedAt === null)) return null;
  return {
    phase: data.phase,
    strikes: data.strikes,
    wish: data.wish,
    startedAt: data.startedAt,
    finishedAt: data.finishedAt,
  };
}

/** 完走履歴1エントリの形を検証する（配列・必須フィールド欠如を弾く）。 */
function isValidHistoryEntry(entry) {
  return (
    entry !== null &&
    typeof entry === 'object' &&
    !Array.isArray(entry) &&
    typeof entry.finishedAt === 'number' &&
    typeof entry.durationMs === 'number' &&
    typeof entry.strikes === 'number' &&
    (entry.wish === null || typeof entry.wish === 'string')
  );
}

/** 完走履歴を読み込む。不正なら []。不正エントリは除外する。 */
export function loadHistory(storage) {
  let raw;
  try {
    raw = storage.getItem(HISTORY_KEY);
  } catch {
    return [];
  }
  if (raw == null) return [];
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data.filter(isValidHistoryEntry);
}

/** 履歴の先頭に record を追加し、HISTORY_LIMIT で切りめて保存する。保存後の配列を返す。 */
export function appendHistory(storage, record) {
  const next = [record, ...loadHistory(storage)].slice(0, HISTORY_LIMIT);
  try {
    storage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Storage 不可でもメモリ上の結果は返す（SPEC §3.5）
  }
  return next;
}

/** ミュート状態（永続化）を読み込む。既定 false。 */
export function loadMuted(storage) {
  try {
    return storage.getItem(MUTED_KEY) === '1';
  } catch {
    return false;
  }
}

/** ミュート状態（永続化）を保存する。 */
export function saveMuted(storage, muted) {
  try {
    storage.setItem(MUTED_KEY, muted ? '1' : '0');
  } catch {
    // Storage 不可でも例外にはしない（SPEC §3.5）
  }
}