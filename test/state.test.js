// state.js の node:test テスト（SPEC §6.1）
// 実行: node --test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TOTAL,
  TARGET_ISO,
  HISTORY_KEY,
  MUTED_KEY,
  HISTORY_LIMIT,
  WISH_MAX_LENGTH,
  createInitialRun,
  startRinging,
  strike,
  remaining,
  formatDuration,
  buildShareText,
  countdownParts,
  formatCountdown,
  serializeRun,
  parseRun,
  loadHistory,
  appendHistory,
  loadMuted,
  saveMuted,
} from '../public/src/state.js';

/** テスト用の簡易 Storage（SPEC §6.1） */
function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

/** 完走済みの run（12分34秒かかった） */
function doneRun(overrides = {}) {
  return {
    phase: 'done',
    strikes: TOTAL,
    wish: null,
    startedAt: 1_000_000,
    finishedAt: 1_000_000 + 754_000, // 12分34秒
    ...overrides,
  };
}

test('createInitialRun: intro フェーズ・初期状態', () => {
  const run = createInitialRun();
  assert.equal(run.phase, 'intro');
  assert.equal(run.strikes, 0);
  assert.equal(run.wish, null);
  assert.equal(run.startedAt, null);
  assert.equal(run.finishedAt, null);
});

test('startRinging: phase / startedAt を設定し wish を正規化する', () => {
  const run = startRinging(createInitialRun(), '  テスト  ', 5000);
  assert.equal(run.phase, 'ringing');
  assert.equal(run.startedAt, 5000);
  assert.equal(run.wish, 'テスト');
});

test('startRinging: 空 wish は null、100字で切り詰める', () => {
  assert.equal(startRinging(createInitialRun(), '   ', 1).wish, null);
  const long = 'あ'.repeat(150);
  assert.equal(startRinging(createInitialRun(), long, 1).wish.length, WISH_MAX_LENGTH);
});

test('startRinging: intro 以外では無変化（ガード）', () => {
  const ringing = startRinging(createInitialRun(), null, 1);
  const again = startRinging(ringing, 'x', 2);
  assert.equal(again, ringing);
  assert.equal(again.phase, 'ringing');
});

test('strike: strikes が加算される', () => {
  const run = strike(startRinging(createInitialRun(), null, 0), 100);
  assert.equal(run.strikes, 1);
  assert.equal(run.phase, 'ringing');
});

test('strike: 107→108 で done 遷移し finishedAt が入る', () => {
  let run = startRinging(createInitialRun(), null, 0);
  for (let i = 1; i < TOTAL; i++) run = strike(run, i);
  assert.equal(run.strikes, TOTAL - 1);
  assert.equal(run.phase, 'ringing');
  run = strike(run, 999);
  assert.equal(run.strikes, TOTAL);
  assert.equal(run.phase, 'done');
  assert.equal(run.finishedAt, 999);
});

test('strike: 108 以降は無変化（冪等）', () => {
  let run = startRinging(createInitialRun(), null, 0);
  for (let i = 0; i < TOTAL; i++) run = strike(run, i);
  const done = run;
  assert.equal(strike(run, 1000), done);
});

test('strike: intro / done フェーズでは無変化', () => {
  const intro = createInitialRun();
  assert.equal(strike(intro, 1), intro);
  const done = doneRun();
  assert.equal(strike(done, 1), done);
});

test('strike: 元の run が変わらない（不変性）', () => {
  const before = startRinging(createInitialRun(), null, 0);
  const snapshot = { ...before };
  strike(before, 1);
  assert.deepEqual(before, snapshot);
});

test('remaining: 0〜108 の範囲、done 時 0', () => {
  assert.equal(remaining(createInitialRun()), TOTAL);
  assert.equal(remaining(startRinging(createInitialRun(), null, 0)), TOTAL);
  assert.equal(remaining(doneRun()), 0);
});

test('formatDuration: 秒のみ・分秒・時間分秒と境界', () => {
  assert.equal(formatDuration(0), '0秒');
  assert.equal(formatDuration(999), '0秒');
  assert.equal(formatDuration(45_000), '45秒');
  assert.equal(formatDuration(59_000), '59秒');
  assert.equal(formatDuration(60_000), '1分0秒');
  assert.equal(formatDuration(754_000), '12分34秒');
  assert.equal(formatDuration(3_599_000), '59分59秒');
  assert.equal(formatDuration(3_600_000), '1時間0分0秒');
  assert.equal(formatDuration(3_723_000), '1時間2分3秒');
});

test('buildShareText: 回数と時間が含まれる（wish なし）', () => {
  const text = buildShareText(doneRun());
  assert.ok(text.includes('108回'));
  assert.ok(text.includes('かかった時間: 12分34秒'));
  assert.ok(text.includes('#除夜の鐘108'));
  assert.ok(!text.includes('手放したもの'));
});

test('buildShareText: wish ありの書式', () => {
  const text = buildShareText(doneRun({ wish: '今年分の不安' }));
  assert.ok(text.includes('手放したもの: 今年分の不安'));
});

test('countdownParts: 目標前・目標ちょうど・目標後', () => {
  const target = Date.parse(TARGET_ISO);
  const before = countdownParts(target - 86_400_000 - 3_600_000 - 60_000, TARGET_ISO);
  assert.equal(before.done, false);
  assert.equal(before.days, 1);
  assert.equal(before.hours, 1);
  assert.equal(before.minutes, 1);
  assert.equal(before.seconds, 0);
  assert.deepEqual(countdownParts(target, TARGET_ISO), {
    days: 0,
    hours: 0,
    minutes: 0,
    seconds: 0,
    done: true,
  });
  assert.equal(countdownParts(target + 1000, TARGET_ISO).done, true);
});

test('formatCountdown: 標準書式と「明けました」', () => {
  assert.equal(
    formatCountdown({ days: 123, hours: 4, minutes: 56, seconds: 7, done: false }),
    '123日 04:56:07',
  );
  assert.equal(
    formatCountdown({ days: 0, hours: 0, minutes: 0, seconds: 0, done: true }),
    '明けました',
  );
});

test('serializeRun / parseRun: ラウンドトリップ一致', () => {
  const run = doneRun({ wish: '願い' });
  assert.deepEqual(parseRun(serializeRun(run)), run);
});

test('parseRun: 不正JSON・範囲外 strikes・未知 phase で null', () => {
  assert.equal(parseRun('{invalid'), null);
  assert.equal(parseRun(JSON.stringify({ ...createInitialRun(), strikes: TOTAL + 1 })), null);
  assert.equal(parseRun(JSON.stringify({ ...createInitialRun(), strikes: -1 })), null);
  assert.equal(parseRun(JSON.stringify({ ...createInitialRun(), phase: 'unknown' })), null);
});

test('parseRun: 非オブジェクト JSON で null', () => {
  assert.equal(parseRun('null'), null);
  assert.equal(parseRun('[]'), null);
  assert.equal(parseRun('"str"'), null);
});

test('parseRun: phase とフィールドの不整合で null', () => {
  // ringing で strikes=TOTAL は到達不能（strike が done 遷移済み）
  assert.equal(
    parseRun(JSON.stringify({ phase: 'ringing', strikes: TOTAL, wish: null, startedAt: 1, finishedAt: null })),
    null,
  );
  // ringing で startedAt なし
  assert.equal(
    parseRun(JSON.stringify({ phase: 'ringing', strikes: 5, wish: null, startedAt: null, finishedAt: null })),
    null,
  );
  // done でタイムスタンプなし
  assert.equal(
    parseRun(JSON.stringify({ phase: 'done', strikes: TOTAL, wish: null, startedAt: null, finishedAt: 2 })),
    null,
  );
  // intro で strikes あり
  assert.equal(
    parseRun(JSON.stringify({ phase: 'intro', strikes: 3, wish: null, startedAt: null, finishedAt: null })),
    null,
  );
});

test('loadHistory: 空 Storage → [] / 不正JSON → [] / 正常配列', () => {
  assert.deepEqual(loadHistory(makeStorage()), []);
  assert.deepEqual(loadHistory(makeStorage({ [HISTORY_KEY]: '{invalid' })), []);
  const record = { finishedAt: 1, durationMs: 2, strikes: TOTAL, wish: null };
  assert.deepEqual(
    loadHistory(makeStorage({ [HISTORY_KEY]: JSON.stringify([record]) })),
    [record],
  );
});

test('loadHistory: 不正エントリ（配列・必須フィールド欠如）は除外', () => {
  const valid = { finishedAt: 1, durationMs: 2, strikes: TOTAL, wish: null };
  const entries = [valid, [1, 2], { finishedAt: 'x' }, null, 42];
  assert.deepEqual(
    loadHistory(makeStorage({ [HISTORY_KEY]: JSON.stringify(entries) })),
    [valid],
  );
});

test('appendHistory: 先頭追加 / 20件超過で切り詰め / 再読込一致', () => {
  const storage = makeStorage();
  const record = (i) => ({ finishedAt: i, durationMs: 1, strikes: TOTAL, wish: null });
  let history = appendHistory(storage, record(1));
  assert.deepEqual(history, [record(1)]);
  history = appendHistory(storage, record(2));
  assert.deepEqual(
    history.map((r) => r.finishedAt),
    [2, 1],
  );
  for (let i = 3; i <= HISTORY_LIMIT + 5; i++) {
    history = appendHistory(storage, record(i));
  }
  assert.equal(history.length, HISTORY_LIMIT);
  assert.equal(history[0].finishedAt, HISTORY_LIMIT + 5);
  assert.deepEqual(loadHistory(storage), history);
});

test('loadMuted / saveMuted: 既定 false / "1"/"0" の往復', () => {
  const storage = makeStorage();
  assert.equal(loadMuted(storage), false);
  saveMuted(storage, true);
  assert.equal(loadMuted(storage), true);
  assert.equal(storage.getItem(MUTED_KEY), '1');
  saveMuted(storage, false);
  assert.equal(loadMuted(storage), false);
  assert.equal(storage.getItem(MUTED_KEY), '0');
});