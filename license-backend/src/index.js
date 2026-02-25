export default {
  async fetch(request, env, ctx) {
    try {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders(env) });
      }

      const url = new URL(request.url);

      if (url.pathname === '/api/health') {
        return json({ ok: true, service: 'x-tweet-deleter-license-api' }, 200, env);
      }

      if (url.pathname === '/api/license/activate' && request.method === 'POST') {
        return handleLicenseActivate(request, env);
      }

      if (url.pathname === '/api/create-checkout-session' && request.method === 'POST') {
        return handleCreateCheckoutSession(request, env);
      }

      if (url.pathname === '/api/license/by-session' && request.method === 'GET') {
        return handleLicenseBySession(url, env);
      }

      if (url.pathname === '/api/stripe-webhook' && request.method === 'POST') {
        return handleStripeWebhook(request, env, ctx);
      }

      return json({ ok: false, message: 'Not Found' }, 404, env);
    } catch (error) {
      console.error('Unhandled error:', error);
      return json({ ok: false, message: 'Internal Server Error' }, 500, env);
    }
  }
};

async function handleLicenseActivate(request, env) {
  const body = await safeJson(request);
  const licenseKey = String(body?.licenseKey || '').trim().toUpperCase();

  if (!licenseKey) {
    return json({ valid: false, message: 'licenseKey is required' }, 400, env);
  }

  const row = await env.DB.prepare(
    `SELECT id, license_key, plan, status, activation_count
     FROM licenses
     WHERE license_key = ?1
     LIMIT 1`
  ).bind(licenseKey).first();

  if (!row) {
    return json({ valid: false, message: 'ライセンスが見つかりません' }, 404, env);
  }

  if (row.status !== 'active') {
    return json({ valid: false, message: 'ライセンスが無効化されています' }, 403, env);
  }

  const now = isoNow();
  await env.DB.prepare(
    `UPDATE licenses
     SET activated_at = COALESCE(activated_at, ?1),
         last_verified_at = ?1,
         activation_count = activation_count + 1
     WHERE id = ?2`
  ).bind(now, row.id).run();

  return json(
    {
      valid: true,
      plan: row.plan,
      licenseId: row.id,
      message: 'ok'
    },
    200,
    env
  );
}

async function handleCreateCheckoutSession(request, env) {
  const secretKey = String(env.STRIPE_SECRET_KEY || '').trim();
  const priceId = String(env.STRIPE_PRO_PRICE_ID || '').trim();

  if (!secretKey) {
    return json({ ok: false, message: 'STRIPE_SECRET_KEY is not configured' }, 500, env);
  }
  if (!priceId) {
    return json({ ok: false, message: 'STRIPE_PRO_PRICE_ID is not configured' }, 500, env);
  }

  const body = await safeJson(request);
  const successUrl = String(body?.successUrl || '').trim();
  const cancelUrl = String(body?.cancelUrl || '').trim();
  const email = String(body?.email || '').trim();

  if (!isValidHttpUrl(successUrl) || !isValidHttpUrl(cancelUrl)) {
    return json({ ok: false, message: 'successUrl and cancelUrl are required' }, 400, env);
  }

  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', successUrl);
  form.set('cancel_url', cancelUrl);
  form.set('line_items[0][price]', priceId);
  form.set('line_items[0][quantity]', '1');
  form.set('allow_promotion_codes', 'true');
  form.set('metadata[plan]', 'pro');
  form.set('payment_intent_data[metadata][plan]', 'pro');
  if (email) {
    form.set('customer_email', email);
  }

  const stripeResponse = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: form.toString()
  });

  const stripeText = await stripeResponse.text();
  let stripeJson = null;
  try {
    stripeJson = JSON.parse(stripeText);
  } catch {
    stripeJson = null;
  }

  if (!stripeResponse.ok) {
    console.error('Stripe create checkout session failed:', stripeText);
    return json(
      {
        ok: false,
        message: stripeJson?.error?.message || 'Failed to create checkout session'
      },
      502,
      env
    );
  }

  return json(
    {
      ok: true,
      checkoutUrl: stripeJson?.url || null,
      sessionId: stripeJson?.id || null
    },
    200,
    env
  );
}

async function handleLicenseBySession(url, env) {
  const sessionId = String(url.searchParams.get('session_id') || '').trim();
  if (!sessionId) {
    return json({ ok: false, message: 'session_id is required' }, 400, env);
  }

  const row = await env.DB.prepare(
    `SELECT license_key, plan, status, email, created_at
     FROM licenses
     WHERE stripe_session_id = ?1
     LIMIT 1`
  ).bind(sessionId).first();

  if (!row) {
    return json({ ok: false, found: false, message: 'License not found for session' }, 404, env);
  }

  return json(
    {
      ok: true,
      found: true,
      licenseKey: row.license_key,
      plan: row.plan,
      status: row.status,
      email: row.email,
      createdAt: row.created_at
    },
    200,
    env
  );
}

async function handleStripeWebhook(request, env, ctx) {
  const rawBody = await request.text();
  const stripeSignature = request.headers.get('stripe-signature') || '';

  const secret = String(env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return json({ ok: false, message: 'STRIPE_WEBHOOK_SECRET is not configured' }, 500, env);
  }

  const verified = await verifyStripeSignature(rawBody, stripeSignature, secret);
  if (!verified.ok) {
    return json({ ok: false, message: verified.message }, 400, env);
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, message: 'Invalid JSON payload' }, 400, env);
  }

  const eventId = String(event?.id || '');
  const eventType = String(event?.type || '');
  if (!eventId || !eventType) {
    return json({ ok: false, message: 'Invalid Stripe event payload' }, 400, env);
  }

  const now = isoNow();
  try {
    await env.DB.prepare(
      `INSERT INTO webhook_events (stripe_event_id, event_type, received_at, status)
       VALUES (?1, ?2, ?3, 'received')`
    ).bind(eventId, eventType, now).run();
  } catch (error) {
    // 重複イベントは冪等に成功扱い
    if (String(error?.message || '').includes('UNIQUE')) {
      return json({ ok: true, duplicate: true }, 200, env);
    }
    throw error;
  }

  try {
    if (eventType === 'checkout.session.completed') {
      await processCheckoutCompleted(event, env);
    }

    await env.DB.prepare(
      `UPDATE webhook_events
       SET processed_at = ?1, status = 'processed'
       WHERE stripe_event_id = ?2`
    ).bind(isoNow(), eventId).run();
  } catch (error) {
    console.error('Webhook processing error:', error);
    await env.DB.prepare(
      `UPDATE webhook_events
       SET processed_at = ?1, status = 'failed', error_message = ?2
       WHERE stripe_event_id = ?3`
    ).bind(isoNow(), truncate(String(error?.message || error), 500), eventId).run();
    return json({ ok: false, message: 'Webhook processing failed' }, 500, env);
  }

  return json({ ok: true }, 200, env);
}

async function processCheckoutCompleted(event, env) {
  const session = event?.data?.object;
  if (!session) {
    throw new Error('checkout.session.completed missing data.object');
  }

  const paymentStatus = String(session.payment_status || '');
  if (paymentStatus !== 'paid') {
    // 未払いは無視（Stripeの後続イベントで paid になる可能性）
    return;
  }

  const sessionId = String(session.id || '');
  if (!sessionId) {
    throw new Error('Stripe session id missing');
  }

  const existing = await env.DB.prepare(
    `SELECT id, license_key FROM licenses WHERE stripe_session_id = ?1 LIMIT 1`
  ).bind(sessionId).first();

  if (existing) {
    return;
  }

  const email =
    String(session.customer_details?.email || '') ||
    String(session.customer_email || '') ||
    null;
  const stripeCustomerId = session.customer ? String(session.customer) : null;
  const paymentIntentId = session.payment_intent ? String(session.payment_intent) : null;

  const plan = inferPlanFromSession(session, env);
  const licenseKey = await generateUniqueLicenseKey(env, plan);

  await env.DB.prepare(
    `INSERT INTO licenses (
      license_key, plan, status, email, stripe_customer_id, stripe_session_id, stripe_payment_intent_id,
      created_at, meta_json
    ) VALUES (?1, ?2, 'active', ?3, ?4, ?5, ?6, ?7, ?8)`
  ).bind(
    licenseKey,
    plan,
    email,
    stripeCustomerId,
    sessionId,
    paymentIntentId,
    isoNow(),
    JSON.stringify({
      amount_total: session.amount_total ?? null,
      currency: session.currency ?? null,
      metadata: session.metadata ?? null
    })
  ).run();

  // TODO: メール送信（Resend等）を入れる場合はここでキュー/送信
}

function inferPlanFromSession(session, env) {
  const configuredProPrice = String(env.STRIPE_PRO_PRICE_ID || '').trim();
  const metadataPlan = String(session?.metadata?.plan || '').trim().toLowerCase();
  if (metadataPlan === 'pro') {
    return 'pro';
  }

  // Stripe Checkout Sessionの line_items は通常 webhook payload に含まれないことがある。
  // MVPでは metadata.plan を使う前提にし、未設定時は pro を返す。
  if (configuredProPrice) {
    return 'pro';
  }
  return 'pro';
}

async function generateUniqueLicenseKey(env, plan) {
  const prefix = String(env.LICENSE_KEY_PREFIX || 'XTD-PRO').trim() || 'XTD-PRO';

  for (let i = 0; i < 10; i++) {
    const candidate = `${prefix}-${randomChunk(4)}-${randomChunk(4)}-${randomChunk(4)}`;
    const exists = await env.DB.prepare(
      `SELECT id FROM licenses WHERE license_key = ?1 LIMIT 1`
    ).bind(candidate).first();
    if (!exists) {
      return candidate;
    }
  }

  throw new Error(`Failed to generate unique license key for plan: ${plan}`);
}

function randomChunk(length) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

async function safeJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function json(data, status = 200, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...corsHeaders(env)
    }
  });
}

function corsHeaders(env) {
  const allowedOrigin = String(env?.ALLOWED_ORIGIN || '*').trim() || '*';
  return {
    'access-control-allow-origin': allowedOrigin,
    'access-control-allow-methods': 'POST, GET, OPTIONS',
    'access-control-allow-headers': 'content-type, stripe-signature'
  };
}

function isoNow() {
  return new Date().toISOString();
}

function truncate(value, max) {
  if (value.length <= max) return value;
  return value.slice(0, max);
}

function isValidHttpUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

async function verifyStripeSignature(rawBody, signatureHeader, webhookSecret) {
  if (!signatureHeader) {
    return { ok: false, message: 'Missing stripe-signature header' };
  }

  const parsed = parseStripeSignature(signatureHeader);
  if (!parsed.timestamp || parsed.signatures.length === 0) {
    return { ok: false, message: 'Invalid stripe-signature header' };
  }

  // Replay対策（緩め）
  const ts = Number(parsed.timestamp);
  if (!Number.isFinite(ts)) {
    return { ok: false, message: 'Invalid stripe-signature timestamp' };
  }
  const ageSec = Math.abs(Math.floor(Date.now() / 1000) - ts);
  if (ageSec > 300) {
    return { ok: false, message: 'Webhook timestamp is too old' };
  }

  const signedPayload = `${parsed.timestamp}.${rawBody}`;
  const expected = await hmacSha256Hex(webhookSecret, signedPayload);
  const matched = parsed.signatures.some((sig) => timingSafeEqualHex(sig, expected));

  if (!matched) {
    return { ok: false, message: 'Invalid Stripe webhook signature' };
  }

  return { ok: true };
}

function parseStripeSignature(header) {
  const parts = String(header)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const result = {
    timestamp: null,
    signatures: []
  };

  for (const part of parts) {
    const [key, value] = part.split('=');
    if (!key || !value) continue;
    if (key === 't') result.timestamp = value;
    if (key === 'v1') result.signatures.push(value);
  }

  return result;
}

async function hmacSha256Hex(secret, message) {
  const keyData = new TextEncoder().encode(secret);
  const msgData = new TextEncoder().encode(message);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', cryptoKey, msgData);
  return bytesToHex(new Uint8Array(signature));
}

function bytesToHex(bytes) {
  let hex = '';
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0');
  }
  return hex;
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
