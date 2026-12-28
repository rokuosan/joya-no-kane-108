// kleshas.js の node:test（配列順＝打順の仕様を保証）
// 実行: node --test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KLESHAS, KLESHA_COUNT, kleshaAt } from '../public/src/kleshas.js';

test('KLESHAS は108語・重複なし', () => {
  assert.equal(KLESHA_COUNT, 108);
  assert.equal(new Set(KLESHAS).size, 108);
});

test('kleshaAt: 1〜108 が配列順に対応する', () => {
  assert.equal(kleshaAt(1), KLESHAS[0]);
  assert.equal(kleshaAt(54), KLESHAS[53]);
  assert.equal(kleshaAt(108), KLESHAS[107]);
});

test('kleshaAt: n=0 は最後の語を返す（呼び出し側の strikes>0 ガード前提）', () => {
  assert.equal(kleshaAt(0), KLESHAS[107]);
});