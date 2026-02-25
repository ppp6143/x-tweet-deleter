# X Tweet Deleter License Backend (Cloudflare Workers + D1)

Cloudflare Workers + D1 で動く、ライセンス認証API / Stripe Webhook / Stripe Checkout Session作成APIです。

## Endpoints
- `GET /api/health`
  - ヘルスチェック
- `POST /api/license/activate`
  - ライセンスキー照合（拡張の Pro 認証）
- `POST /api/create-checkout-session`
  - Stripe Checkout Session を発行し、`checkoutUrl` を返す（LPの Pro 購入ボタン用）
- `POST /api/stripe-webhook`
  - Stripe `checkout.session.completed` を処理し、ライセンスキーを自動発行

## 前提
- Cloudflare Workers
- Cloudflare D1
- Stripe（Checkout を使う場合）

## セットアップ
1. D1 を作成

```bash
wrangler d1 create xtd-license-db
```

2. `wrangler.toml` の D1 設定を更新
- `database_name = "xtd-license-db"`
- `database_id = "<作成時に表示されたID>"`

3. スキーマ投入（remote）

```bash
wrangler d1 execute DB --remote --file=./schema.sql
```

4. Secret / Vars 設定

必須:
- `STRIPE_SECRET_KEY`（Checkout API を使う場合）
- `STRIPE_WEBHOOK_SECRET`（Webhook を使う場合）

任意:
- `STRIPE_PRO_PRICE_ID`（Pro の Stripe Price ID）
- `ALLOWED_ORIGIN`（LP ドメイン。未設定なら `*`）
- `LICENSE_KEY_PREFIX`（デフォルト `XTD-PRO`）

```bash
wrangler secret put STRIPE_SECRET_KEY
wrangler secret put STRIPE_WEBHOOK_SECRET
```

5. デプロイ

```bash
wrangler deploy
```

## ライセンス認証 API
### `POST /api/license/activate`

Request:

```json
{
  "licenseKey": "XTD-PRO-ABCD-EFGH-IJKL",
  "app": "x-tweet-deleter",
  "version": "1.0.0"
}
```

Success:

```json
{
  "valid": true,
  "plan": "pro",
  "licenseId": 1,
  "message": "ok"
}
```

## Stripe Checkout Session API
### `POST /api/create-checkout-session`

Request:

```json
{
  "successUrl": "https://your-site.pages.dev/success.html",
  "cancelUrl": "https://your-site.pages.dev/#pricing",
  "email": "optional@example.com"
}
```

Success:

```json
{
  "ok": true,
  "checkoutUrl": "https://checkout.stripe.com/c/pay/...",
  "sessionId": "cs_test_..."
}
```

LP 側の処理例:

```js
const res = await fetch('https://<your-worker>.workers.dev/api/create-checkout-session', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    successUrl: 'https://<your-lp>/success.html',
    cancelUrl: 'https://<your-lp>/#pricing'
  })
});
const data = await res.json();
if (data.ok && data.checkoutUrl) {
  location.href = data.checkoutUrl;
}
```

## Stripe Webhook
- Endpoint: `https://<your-worker>.workers.dev/api/stripe-webhook`
- Event: `checkout.session.completed`
- 推奨: Checkout Session 作成時に `metadata.plan = "pro"` を付与（本実装は付与済み）

## 拡張（popup.js）設定
`popup.js` の `LICENSE_AUTH_CONFIG` を Worker URL に合わせます。

```js
const LICENSE_AUTH_CONFIG = {
  mode: 'remote',
  apiBaseUrl: 'https://<your-worker>.workers.dev',
  activatePath: '/api/license/activate'
};
```
