# 除夜の鐘 108 仕様書（SPEC）

- 状態: 承認（lead レビュー済み、planner ドラフトを基に確定）
- 日付: 2026-12-27
- 関連: [ADR-0002](adr/0002-app-selection.md)（アプリ選定）、[ADR-0003](adr/0003-module-and-test-strategy.md)（モジュールとテスト）、[ADR-0004](adr/0004-cloudflare-workers-deploy.md)（デプロイ）

## 1. 概要・ゴール・非ゴール

### 1.1 概要

「除夜の鐘 108」は、大晦日に寺院で108回の鐘を鳴らして108の煩悩を消す体験をブラウザで再現する静的Webアプリである。ユーザーは鐘を鳴らすたびに煩悩が一つ消え、ripple と花びらの演出でフィードバックを受け、108回鳴らし切ると完走カードと新年のカウントダウンで締めくくる。

### 1.2 ゴール

- 鐘を鳴らす操作（クリック / タップ / スペースキー）が気持ちよく、音・視覚・読み上げの3経路でフィードバックが返ること
- 音源ファイルを使わず Web Audio API でリアルタイム合成すること
- 完走までに「かかった時間」「鳴った回数」「（任意の）願い」が記録され、シェア用テキストとしてコピーできること
- 2027-01-01T00:00:00+09:00 までのカウントダウンが常時表示されること
- 完走履歴が localStorage に保存され、再訪時に確認できること
- 中核ロジックを純粋関数として切り出し、`node:test` でテスト可能にすること
- Cloudflare Workers に静的アセットとしてデプロイできること（ADR-0004）

### 1.3 非ゴール

- バックエンド、アカウント、サーバー側保存
- 音声ファイル・画像・Webフォントなど外部アセットの利用
- ビルド工程、フレームワーク、依存パッケージの追加（package.json は `name` / `type: module` / `private` 宣言のみに使用、5章参照）
- PWA化（manifest / service worker）、モバイルネイティブ化
- 多言語対応（日本語のみ）

### 1.4 技術制約（lead 決定済み・変更しない）

- HTML / CSS / JS のみ。ビルド工程なし、バックエンドなし、外部依存なし
- ES modules（`<script type="module">`）を使用
- `file://` では ES modules が動かないため、ローカルサーバー（例: `python3 -m http.server 8000`）での起動を前提とする
- 対象はモダンブラウザ最新版（Chrome / Firefox / Safari / Edge）

## 2. ユーザーフロー

```
[起動]
  │  localStorage に進行中データ（joya108:run:v1）があれば復元
  ▼
[intro フェーズ]
  ・タイトル・カウントダウン・過去の完走履歴（最大5件）を表示
  ・願い入力（任意、1行・最大100字）
  ・「鐘を鳴らし始める」ボタン
  ▼
[ringing フェーズ]
  ・鐘（梵鐘SVG: 吊り輪・鐘体・打帯・縁）を クリック / タップ / スペースキー で鳴らす
  ・鳴らすたび: 鐘の音（合成）+ 揺れ + 打帯の光 + 花びら + 「『煩悩』を手放した」の浮遊表示と aria-live 通知
  ・108個の灯が1つずつ消えていく可視化
  ・残り回数カウンターが 108 → 0 へ減る
  ▼
[done フェーズ]（108回目到達時）
  ・完走カード: かかった時間・鳴った回数（108回）
  ・願いを入力していた場合、願いの解放演出（浮き上がる表示）
  ・シェア用テキストのコピーボタン
  ・「もう一度鳴らす」ボタン（intro へ戻る）
  ・完走履歴に1件追加（localStorage）
```

- 願い入力は任意。空欄でも完走できる。
- ringing 中にリロードしても進行が復元される（`startedAt` は保持され、経過時間は継続）。
- done フェーズでのリロードでは完走カードを再表示する（履歴の二重追加はしない）。

## 3. 状態機械（public/src/state.js の純粋関数設計）

`state.js` は DOM・Web Audio・localStorage 実体を直接触れず、**Storage 相当のオブジェクト（`getItem` / `setItem` / `removeItem` を持つもの）を引数で受け取る**。これにより node:test でブラウザなしにテストできる。

### 3.1 定数

```js
export const TOTAL = 108;
export const TARGET_ISO = '2027-01-01T00:00:00+09:00'; // 新年の時点（固定オフセット）
export const HISTORY_KEY = 'joya108:history:v1';
export const RUN_KEY = 'joya108:run:v1';
export const MUTED_KEY = 'joya108:muted:v1';
export const HISTORY_LIMIT = 20;
export const WISH_MAX_LENGTH = 100;
```

### 3.2 状態の形

```js
// run（1回の完走までの状態）
{
  phase: 'intro' | 'ringing' | 'done',
  strikes: number,          // 0〜108
  wish: string | null,      // 任意。trim 済み・最大100字
  startedAt: number | null, // Date.now() ms。ringing 突入時に設定
  finishedAt: number | null,// Date.now() ms。done 遷移時に設定
}

// 完走履歴1件
{
  finishedAt: number,     // ms
  durationMs: number,     // finishedAt - startedAt
  strikes: number,        // 常に108
  wish: string | null,
}
```

### 3.3 純粋関数の一覧

| 関数 | 入力 | 出力 | 説明 |
|---|---|---|---|
| `createInitialRun()` | なし | run | `phase: 'intro'`, `strikes: 0`, `wish: null`, `startedAt/finishedAt: null` |
| `startRinging(run, wish, now)` | run, wish文字列, ms | 新しい run | `phase: 'ringing'`, `startedAt: now`。wish は trim・100字切り詰め・空なら null。`phase !== 'intro'` の run に対する呼び出しは現在の run をそのまま返す（ガード） |
| `strike(run, now)` | run, ms | 新しい run（不変） | `strikes + 1`。`strikes === TOTAL` になった瞬間に `phase: 'done'`, `finishedAt: now`。`phase !== 'ringing'` または `strikes >= TOTAL` の run に対する strike は同じ run を返す（冪等・ガード） |
| `remaining(run)` | run | number | `TOTAL - strikes`（0未満にならない） |
| `formatDuration(ms)` | ms | string | `"45秒"` / `"12分34秒"` / `"1時間2分3秒"` 形式。ms < 1000 なら `"0秒"` |
| `buildShareText(run)` | run | string | シェア用テキスト（3.4） |
| `countdownParts(nowMs, targetIso)` | ms, ISO文字列 | `{ days, hours, minutes, seconds, done }` | 目標までの残り。`nowMs >= target` なら `done: true` と全部0 |
| `formatCountdown(parts)` | parts | string | `"123日 04:56:07"` 形式。`done` なら `"明けました"` |
| `serializeRun(run)` / `parseRun(json)` | run / 文字列 | 文字列 / run | 進行の保存と復元。`parseRun` は不正JSON・スキーマ不一致（phase と strikes / タイムスタンプの不整合を含む）・strikes 範囲外で `null` を返す（呼び出し側が intro にフォールバック） |
| `loadHistory(storage)` | Storage | 履歴配列 | `HISTORY_KEY` を読む。不正なら `[]` |
| `appendHistory(storage, record)` | Storage, 1件 | 新しい履歴配列 | 先頭に追加し `HISTORY_LIMIT`（20件）で切り詰め、保存して返す |
| `loadMuted(storage)` / `saveMuted(storage, muted)` | Storage | boolean / void | ミュート状態の永続化（MUTED_KEY）の読み書き。audio.js の setMuted / isMuted（gain 操作）とは別責務。4.2 参照 |

### 3.4 シェアテキストの書式

```
除夜の鐘 108
108回の鐘を鳴らし、108の煩悩を消しました。
かかった時間: {formatDuration(run.finishedAt - run.startedAt)}
{wish がある場合のみ: 手放したもの: {wish}}
#除夜の鐘108
```

wish がない場合は「手放したもの」行を省略する。コピーは `navigator.clipboard.writeText` を主経路とし、失敗時は 4.8 のフォールバックを使う。

### 3.5 localStorage スキーマ

| キー | 内容 | 上限・方針 |
|---|---|---|
| `joya108:run:v1` | 進行中 run の JSON（intro/ringing/done すべて） | 1件。done 後も保持し、リロードで完走カードを再表示できる。「もう一度鳴らす」で intro run にリセット |
| `joya108:history:v1` | 完走履歴の JSON 配列 | newest first、最大20件（`HISTORY_LIMIT`） |
| `joya108:muted:v1` | `"1"` または `"0"` | ミュート設定 |

- 読み書きはすべて try/catch で包み、Storage 不可（プライベートモード等）でもアプリが動くようにする。
- スキーマ変更時はキーの `:v1` を上げる（旧データは破棄でよい）。

### 3.6 フェーズ遷移図

```
intro ──startRinging(wish)──▶ ringing ──strike()×108──▶ done
  ▲                                                      │
  └──────────────「もう一度鳴らす」（run を createInitialRun へ）┘
```

- `strike()` は `phase === 'ringing'` でのみ有効（他フェーズでは無変化の run を返す）。
- done 遷移は `strike()` 内で完結させる。履歴への追加は main.js が **`strike()` が done 遷移した瞬間（ライブ遷移）にのみ**行う。リロード時は done カードを表示するが追加しない（フラグ不要: 「ライブ遷移時のみ追加」でガードが自明になる）。

## 4. 各機能の詳細

### 4.1 鐘インタラクションと aria-live

- 鐘は `<button>` 要素（`#bell`）とする。マウス / タップは `click` のみで処理する。
- スペースキー: document レベルの `keydown` で処理する。フォーカスされている要素が操作可能要素（input / textarea / button / select / a / contenteditable）の場合はその要素のネイティブ挙動に任せ、strike しない。それ以外（例: body）では strike を発火し `preventDefault()` する（ページスクロール防止）。`#bell` 自身にフォーカスがある場合はネイティブの `click` が発火するため、document 側はスキップされる（操作可能要素ルールに包含）。
- ringing フェーズ突入時は `#bell.focus()` して、すぐにスペースキーで鳴らせるようにする。
- 連打対策: 音のボイス上限（4.2）とあわせて、100ms 未満の間隔の連打は視覚エフェクトのみ抑止してよいが、`strike()` のカウントは毎回確実に行う。
- aria-live: 読み上げには恒常的な視覚的非表示ライブ領域（`#sr-status`、`role="status" aria-live="polite"`）を使う。一打ごとに「『煩悩』を手放した。残り n 回」、done 遷移時は「『最後の煩悩』を手放した。完走しました」に更新する（ライブ打のみ。復元時は counter のみ）。可視の `#status`（ringing セクション内）は表示用であり aria-live は持たせない（done 時に display:none になるため読み上げられないため）。
- 鐘のボタンには `aria-label="鐘を鳴らす（残り n 回）"` を付け、カウンター更新時に同期する。

### 4.2 音の合成設計（public/src/audio.js）

- **AudioContext は最初のユーザージェスチャ（鐘のクリック/タップ、またはミュートトグル）で生成・`resume()` する**。自動再生ポリシーによりロード時生成は suspended になるため禁止。
- **合成音の構造**（打撃1回 = 部分振動の加算 + 打撃ノイズ）:
  - 基音 `f0 = 105 Hz`（梵鐘の低い響きを想定）
  - 部分振動の周波数比・振幅・減衰（指数減衰、attack 5ms）:

    | 倍率 | 振幅 | 減衰 | 役割 |
    |---|---|---|---|
    | 0.5 | 0.50 | 8.0s | うねり（hum） |
    | 1.0 | 1.00 | 6.0s | 基音（tonic） |
    | 1.2 | 0.60 | 4.0s | 短3度 |
    | 1.5 | 0.40 | 3.0s | 5度 |
    | 2.0 | 0.50 | 2.5s | オクターブ |
    | 2.5 | 0.25 | 2.0s | 上位 |
    | 3.0 | 0.30 | 1.5s | 上位 |

  - 各部分振動は `OscillatorNode`（sine）+ `GainNode`（指数減衰 envelope）。hum だけ2オシレータ（±0.3% デチューン）でうねりを出す。表の振幅はオシレータ1つあたり（hum は2オシレータそれぞれが 0.50 で鳴る）。
  - **打撃ノイズ**: 0.05秒の白色ノイズバッファを `BiquadFilterNode`（bandpass、中心 2kHz、Q≈1）に通し、50ms の指数減衰。打撃の「アタック」を表現。
- **マスタ체인**: 各 voice → masterGain(0.8) → `DynamicsCompressorNode` → destination。連打時のクリップ防止。
- **ボイス上限**: 同時発音6 voice を超えたら最古の voice を停止（steal）。
- **ミュート**: audio.js の `setMuted(bool)` / `isMuted()` は **masterGain とメモリ上の状態のみ操作**する（ミュート時は masterGain を 0 にし、合成自体もスキップ）。**`MUTED_KEY` への永続化は main.js の責務**（state.js の `loadMuted` / `saveMuted` 経由）。ミュートトグルは UI に常設（鐘と別に配置）。
- audio.js は state.js を参照せず、`playStrike()` / `setMuted()` / `isMuted()` / `unlock()` の最小APIのみ公開する。`unlock()` はユーザージェスチャ内で AudioContext を生成・resume するためのもので、ミュートトグルからも呼ぶ。

### 4.3 ビジュアル

- **配色・書体**: 深夜の空（濃紺〜墨黒のグラデーション、星を静かに散らす程度でよい）、アクセントは金（#d4af37 系）と白。書体は明朝体: `"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif` のフォールバックチェーン（Webフォントは読み込まない）。
- **打撃フィードバック**: 鐘形状に合わせた揺れ（bell-sway、吊り輪軸）＋打帯の光（band-glow）。円形 ripple は鐘形状と不整合のため廃止し、揺れ＋打帯＋花びら＋音に一本化する。
- **花びら canvas（public/src/particles.js）**:
  - 鐘の後ろに全面配置の `<canvas>`（`pointer-events: none`、`devicePixelRatio` 対応、`resize` で再サイズ）。
  - 1打につき鐘の中心から8〜15枚の花びらを生成。金色・白・薄紅のパレット、下方向へゆらぎながら落下、寿命3〜5秒でフェードアウト。
  - 粒子は配列で管理し、寿命切れを除去。`requestAnimationFrame` ループは粒子0のとき停止する。
- **prefers-reduced-motion**: `matchMedia('(prefers-reduced-motion: reduce)')` が true のとき、花びら・揺れ・打帯の光・脈動・煩悩の浮遊・願いの浮き上がり演出を無効化（静的な表示切替のみ）。音は維持。sr-status の煩悩の意味は維持する。
- **煩悩の可視化**: 108の煩悩に名前（`src/kleshas.js`）を与え、灯り（煩悩の札）を1つずつ消す。消えるとき「『煩悩』を手放した」が鐘の上に浮かぶ（`#klesha-float`）。done カードに「最後に手放したもの」を表示する。

### 4.4 願いの解放演出

- intro フェーズで願いを入力（`<input type="text" maxlength="100">`、任意、空可）。
- done 遷移時、完走カード内に願いのテキストを浮き上がる演出（フェード+移動、1.5秒）で表示する。reduced-motion 時は即時表示。
- 願いは `textContent` で描画し、HTML として解釈させない（innerHTML は使わない）。

### 4.5 完走カード

- 表示内容: かかった時間（`formatDuration(finishedAt - startedAt)`）、鳴った回数（108回）、願い（あれば）。
- シェアテキストのコピーボタン: `buildShareText(run)` の結果を `navigator.clipboard.writeText` でコピー。成功時に「コピーしました」を aria-live で通知。
- コピー失敗時のフォールバックは 4.8。

### 4.6 カウントダウン

- 目標: `TARGET_ISO = '2027-01-01T00:00:00+09:00'`（固定オフセット。ユーザーのローカルタイムゾーンに依存しない）。
- `setInterval` 1秒ごとに `Date.now()` を `countdownParts` に渡し `formatCountdown` で表示。`done: true` なら「明けました」に切替えて interval を解除。
- 表示位置: 全フェーズで共通のヘッダーに常設。

### 4.7 localStorage 履歴

- キー: `joya108:history:v1`（3.5参照）。配列 JSON、newest first、最大20件。
- intro フェーズと done カードに「過去の完走」を最大5件表示（日付 + 時間 + 所要時間 + 願いの有無）。全件表示はしない。日付・時間は `toLocaleString('ja-JP')` で整形する（main.js の責務）。表示件数は main.js の `DISPLAY_HISTORY_LIMIT` で制御する（state.js の `HISTORY_LIMIT` とは別概念）。
- 読み書きは try/catch。Storage 不可でも完走カード・シェアは動く（履歴なしで続行）。

### 4.8 clipboard フォールバック

1. 主経路: `navigator.clipboard.writeText(text)`
2. 失敗・非対応時: 非表示の `<textarea>` にテキストを入れ `select()` + `document.execCommand('copy')`
3. それでも失敗時: テキストを画面の読み取り専用欄に表示し「手動でコピーしてください」と案内

### 4.9 デプロイ（Cloudflare Workers）

詳細は [ADR-0004](adr/0004-cloudflare-workers-deploy.md)。

- アプリ一式は `public/` に置き、Workers Static Assets（assets-only Worker）としてデプロイする。
- デプロイ: `cf deploy public`。Worker 名は package.json の `name`（`joya-no-kane-108`）から取る。再デプロイも同様。
- デプロイ先アカウント: `rokuosan`（cf CLI 認証済みアカウント）。
- デプロイ後の URL: https://joya-no-kane-108.km3.workers.dev（README に記載済み）。
- （注）当初は wrangler.jsonc を使う計画だったが、cf CLI が Wrangler 設定のマイグレーションと devDependencies のインストールを要求するためディレクトリ引数形式に廃止。詳細は ADR-0004 の更新節。

## 5. ファイル構成と責務

```
public/
  index.html          … 唯一のHTML。3フェーズのセクションをすべて持ち、
                        class（.is-active）で切り替え。script type="module" で
                        src/main.js を読み込む。aria-live 領域、鐘ボタン、
                        カウンター、灯グリッド、願い入力、完走カード、
                        カウントダウン表示、ミュートトグルの DOM を定義する。
  style.css           … 配色・明朝体・ripple アニメーション・reduced-motion
                        メディアクエリ・各フェーズのレイアウト。
  src/
    state.js          … 3.3 の純粋関数のみ。DOM・Audio・Storage 実体に触れない。
                        Storage は引数で受け取る。
    audio.js          … Web Audio 合成。AudioContext のジェスチャ生成、voice 管理、
                        ミュート。state.js に依存しない。
    particles.js      … 花びら canvas の粒子システムと reduced-motion 判定。
                        state.js に依存しない。
    main.js           … 唯一の「つなぎ役」。DOM 取得、イベント配線、state.js の関数を
                        呼ぶ、audio/particles を起動、localStorage（実 Storage）の
                        読み書き、ミュートの永続化、カウントダウンの interval、done 検知時の履歴追加。
test/
  state.test.js       … node:test による state.js のテスト（6章参照）。
                        `../public/src/state.js` を import する。
package.json          … `name`（joya-no-kane-108、cf deploy の Worker 名付け）、
                        `type: module`、`private: true` を宣言。node:test が
                        public/src/state.js を ESM として import するため。
                        依存パッケージは持たない。
```

- 依存方向: `main.js → {state.js, audio.js, particles.js}` の一方向のみ。循環依存を作らない。
- ルートの `package.json` は `name` / `type: module` / `private: true` を宣言（依存なし）。`type: module` により Node が `test/state.test.js` と `public/src/state.js` を ESM として解釈する（ADR-0003 参照）。`name` は `cf deploy public` の Worker 名付けに使い、`private: true` は誤 publish 防止の防波堤。
- `public/` にはアプリ実行に必要なファイルのみを置く（docs / test は含めない）。これにより `cf deploy public` のアップロード対象が明確になる。
- `index.html` はローカルサーバー経由で開く前提（`file://` 非対応である旨を README に記載）。

## 6. テスト方針

### 6.1 node:test でテストする関数（test/state.test.js）

| 関数 | テストケース |
|---|---|
| `createInitialRun` | phase が intro、strikes が 0、wish / startedAt / finishedAt が null |
| `strike` | strikes が加算される / 107→108 で done 遷移し finishedAt が入る / 108 以降の strike は無変化（冪等） / intro・done フェーズでは無変化 / 不変性（元の run が変わらない） |
| `remaining` | 0〜108 の範囲、done 時 0 |
| `startRinging` | wish の trim・100字切り詰め・空文字→null / startedAt が設定される / 非 intro フェーズでは無変化（ガード） |
| `formatDuration` | 秒のみ・分秒・時間分秒の境界（59秒→60秒、59分→60分） |
| `buildShareText` | 回数と時間が含まれる / wish あり・なしの2書式 |
| `countdownParts` | 目標前・目標ちょうど（done: true）・目標後 |
| `formatCountdown` | 標準書式と「明けました」 |
| `serializeRun` / `parseRun` | ラウンドトリップ一致 / 不正JSON・非オブジェクトJSON・範囲外 strikes・未知 phase・phase フィールド不整合で null |
| `loadHistory` | 空 Storage → [] / 不正JSON → [] / 正常配列 / 不正エントリは除外 |
| `appendHistory` | 先頭追加 / 20件超過で切り詰め / 保存結果が再読込一致 |
| `loadMuted` / `saveMuted` | 既定 false / "1"/"0" の往復 |

- テスト用の Storage は `{ getItem, setItem, removeItem }` を持つ簡易オブジェクトをテスト内で定義して使う。
- 実行: `node --test`（Node.js 20 以上、node:test 安定版。README 記載済み）。ルートの package.json の `type: module` が前提。

### 6.2 テストしない範囲と理由

- **audio.js**: Web Audio API は node に存在しない。合成の正しさは耳と手動確認（鳴らして音・減衰・ミュート・連打時の破綻確認）。
- **particles.js**: canvas / rAF は node にない。reduced-motion 判定は main.js 側のモックで間接的にのみ確認。
- **main.js の DOM 配線**: DOM 非依存を貫くため、UI の結合は手動QA（クリック/タップ/スペース、リロード復元、aria-live の読み上げ、clipboard コピー）で行う。
- 理由の共通原則: 純粋関数にロジックを寄せることで node で検証できる範囲を最大化し、残りは「ブラウザで動くこと」の検証に限定する。

## 7. エッジケース

| ケース | 扱い |
|---|---|
| 108回ちょうど | `strike()` が 107→108 の瞬間に done 遷移。以降の strike は無視（ガード済み）。done 表示後のクリックは何も起きない |
| ringing 中のリロード | `joya108:run:v1` から run を復元。`startedAt` は保持されるため経過時間は継続 |
| done 中のリロード | 完走カードを再表示。履歴は追加済みなので二重追加しない（保存済み run の finishedAt で判定） |
| タイムゾーン | カウントダウンは固定オフセット `+09:00`（JST）基準。ユーザーのローカル TZ に依存しない |
| AudioContext 生成失敗 / suspended | try/catch で握りつぶさず console.warn のみ。音なしでもアプリは完全動作（ビジュアル・カウントは維持） |
| clipboard 失敗 | 4.8 のフォールバック（textarea → 手動コピー案内） |
| Storage 不可（プライベートモード等） | 読み書きすべて try/catch。履歴・ミュート・進行復元なしで完走まで動作 |
| 願いに改行・絵文字 | input は1行（`type="text"`）。絵文字は trim 後そのまま保存（最大100字は code unit 基準で許容） |
| prefers-reduced-motion | 花びら・ripple・浮き上がり演出を無効化。音とカウントは維持 |
| 新年経過後（2027-01-01 以降） | カウントダウンは「明けました」表示。アプリ本体は通常どおり動作 |

## 8. 実装の推奨順序（PR 分割）

1. **PR#1 docs**: 本仕様書 + ADR-0003 / ADR-0004 + README 更新（この PR）
2. **PR#2 feat**: スキャフォールド + コアインタラクション
   - `public/` スキャフォールド（index.html / style.css / src/main.js の骨格）
   - `public/src/state.js`（純粋関数）+ `test/state.test.js`
   - 鐘ボタン・カウンター・灯グリッド・ripple・花びら（音なし）
   - フェーズ遷移と localStorage 進行復元
3. **PR#3 feat**: 音
   - `public/src/audio.js`（合成・voice 管理・ミュート）
   - ミュートトグル UI
4. **PR#4 feat**: 願い・完走・シェア・履歴・カウントダウン
   - 願い入力と解放演出、完走カード、clipboard、履歴表示、カウントダウン
5. **PR#5 chore**: デプロイ + 仕上げ
   - `cf deploy public` で実デプロイ、README に URL 記載（wrangler.jsonc は廃止、ADR-0004 参照）
   - a11y / reduced-motion の最終確認、TEAM_LOG 総括

各 PR は Worker が feature ブランチで実装・コミットし、Reviewer がレビュー後に Lead がマージする。コミットは作業単位で細かく切る（ADR-0001 の運用メモ参照）。
