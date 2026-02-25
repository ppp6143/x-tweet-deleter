# X Tweet Deleter

X（旧Twitter）の自分の投稿削除・リポスト（RT）解除を補助する Chrome系ブラウザ拡張です。

## 主な機能
- 自分の投稿削除
- リポスト（RT）解除
- 速度設定（無料版は標準のみ）
- 日付指定削除（Pro）
- キーワード削除（Pro）
- 無料版 1日50件制限
- Proライセンス認証（Cloudflare Workers + D1 API）

## 動作環境
- Google Chrome / Microsoft Edge / Brave などの Chrome系ブラウザ
- X Web (`x.com`, `twitter.com`)

## 導入（無料版）
- LP / 導入ページ: `x-tweet-deleter-website` フォルダ内の `index.html`, `x-tweet-deleter-install.html`
- GitHub Releases から ZIP をダウンロードして展開
- `chrome://extensions/` で「デベロッパーモード」ON → 「パッケージ化されていない拡張機能を読み込む」

## Proライセンス
- Stripe Checkout + Webhook + Cloudflare Workers + D1 を利用
- バックエンド実装は `license-backend/` にあります

## 開発メモ
- 文字コードは UTF-8 で統一してください（文字化け防止）
- XのUI変更により動作しなくなる可能性があります
