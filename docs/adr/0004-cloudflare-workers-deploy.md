# ADR-0004: Cloudflare Workers へのデプロイ

- 状態: 承認
- 日付: 2026-12-27
- 備考: ユーザーからプロジェクト中盤に追加された要件（「Cloudflare Workers にデプロイできるように。cf CLI を使えば色々リソースを作成できる」）

## 背景

アプリを公開アクセスできる場所にデプロイしたい。ユーザーのマシンでは:

- `cf` CLI 1.4.0（Cloudflare 公式新CLI）が認証済み（account: `rokuosan` のみ）
- `wrangler` 4.167.0 が mise 経由で利用可能
- `cf deploy <dir>` は assets-only Worker としてデプロイできる
- cf CLI は Wrangler 設定ファイル（wrangler.jsonc / wrangler.toml）も読める

候補:

1. Workers Static Assets（assets-only Worker）+ `cf deploy`
2. Cloudflare Pages（新規プロジェクトには非推奨と明記されている）
3. Worker スクリプトからアセットを返す方式

## 決定

方式1を採用する。

- アプリ一式を `public/` に置く
- デプロイは `cf deploy public`（assets-only Worker）。Worker 名は package.json の `name`（`joya-no-kane-108`）から取る
- アカウントは `rokuosan`（cf CLI の認証済みアカウント）

### 更新（PR#5, 2026-12-27）: wrangler.jsonc の廃止

当初は `wrangler.jsonc` + `cf deploy` を計画していたが、実測で cf CLI（1.4.0）が
Wrangler 設定を独自形式（cloudflare.config.ts）へマイグレーションし、devDependencies
（cf, typescript）のインストールと package-lock.json の生成を要求した。これは
プロジェクトの「依存なし」原則（ADR-0003）と矛盾するため廃止した。

ディレクトリ引数形式 `cf deploy public` はマイグレーションなしで干净に動作する:

- `public/` を assets-only Worker としてデプロイ
- Worker 名は package.json の `name` から取得
- 設定ファイル・依存ともに不要

よって wrangler.jsonc は置かず、デプロイは `cf deploy public` に一本化する。

## 理由

- Workers Static Assets は Cloudflare 公式が静的サイトの新規プロジェクトに推奨する方式
- Worker スクリプト不要で、静的アセットの配信だけなら最も単純
- `public/` に分離することで、docs / test などがアップロード対象になるのを防ぐ
- cf CLI はユーザーが指定したツールであり、認証済み・リソース作成も可能なため運用を一本化できる

## 検討した代替

- Cloudflare Pages: 新規プロジェクトには非推奨（Workers への移行が公式方針）
- Worker スクリプト経由の配信: 静的配信に複雑な脚本は不要
- リポジトリルート直置き + `.assetsignore`: アップロード対象の管理が複雑になりがち

## 結果

- Worker 名: `joya-no-kane-108`
- デプロイ後の URL: https://joya-no-kane-108.km3.workers.dev（README に記載）
- 再デプロイも `cf deploy public` で同じコマンド
- デプロイは PR#5（chore）で実施（Version ID: a5a8c329-ee7b-4041-9fbf-35a931f568a3）
