# ADR-0003: モジュールシステムとテスト戦略

- 状態: 承認
- 日付: 2026-12-27

## 背景

静的Webアプリ（ビルド工程なし）で、核心ロジックをテスト可能にしたい。
候補:

1. ES modules（`<script type="module">`）+ 純粋関数を別ファイルに切り出し + `node:test`
2. 従来型スクリプト（global 汚染）+ テスト用にファイルを読み込んで eval する独自ハーネス
3. ビルドツール（Vite 等）+ テストランナー導入

## 決定

方式1を採用する。

- アプリは `public/` 配下、ES modules で構成する
- DOM 非依存の純粋関数を `public/src/state.js` に集約し、Storage は引数で注入する
- `node:test`（標準機能）で `state.js` をテストする（`test/state.test.js`）
- DOM・Web Audio・canvas の結合は手動QAとする

## 理由

- `node:test` は Node 標準で依存追加が不要（KISS / YAGNI）
- ES modules はブラウザネイティブで、node からも同じファイルを import できる
  （ルートに `package.json` を置き `"type": "module"` のみ宣言する。依存パッケージは持たない）
- 純粋関数にロジックを寄せることで、node で検証できる範囲を最大化できる
- 方式3はビルド工程が増え、一晩のハッカソンでは過剰

## 結果

- `file://` で ES modules が動かないため、ローカルサーバー必須となる（README に明記）
- audio.js / particles.js / main.js の DOM 配線は自動テストの対象外（SPEC 6.2 に理由を明記）
- Storage 注入により、localStorage なしでも状態機械をテストできる