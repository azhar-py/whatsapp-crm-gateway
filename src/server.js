'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { GatewayError } = require('./errors');

const sha256 = (value) => createHash('sha256').update(value).digest();

function createApp({ gateway, apiKey, bodyLimit = '25mb' }) {
  if (typeof apiKey !== 'string' || apiKey.length < 16) {
    throw new Error('API_KEY must be at least 16 characters. Generate one with: openssl rand -hex 32');
  }
  const expected = sha256(apiKey);
  // Hashing first gives equal lengths, which timingSafeEqual requires.
  const matches = (key) => typeof key === 'string' && timingSafeEqual(sha256(key), expected);

  const requireKey = (req, res, next) => {
    const bearer = /^Bearer (.+)$/i.exec(req.get('authorization') || '')?.[1];
    if (matches(req.get('x-api-key') ?? bearer)) return next();
    throw new GatewayError(401, 'unauthorized', 'Invalid or missing API key.');
  };

  // Browsers cannot send x-api-key, so /qr also accepts the key as a Basic password.
  // Only this read-only page does: browsers resend Basic credentials automatically,
  // which would expose state-changing routes to cross-site requests.
  const requireKeyOrBasic = (req, res, next) => {
    const basic = /^Basic (.+)$/i.exec(req.get('authorization') || '')?.[1];
    if (basic) {
      const decoded = Buffer.from(basic, 'base64').toString();
      if (matches(decoded.slice(decoded.indexOf(':') + 1))) return next();
    } else if (req.get('x-api-key') || req.get('authorization')) {
      return requireKey(req, res, next);
    }
    res.set('www-authenticate', 'Basic realm="WhatsApp gateway (password = API key)"');
    throw new GatewayError(401, 'unauthorized', 'Invalid or missing API key.');
  };

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
    next();
  });

  app.get('/health', (req, res) => res.json({ ok: true }));

  app.get('/status', (req, res) => {
    res.json({ connected: gateway.status === 'ready', status: gateway.status });
  });

  app.get('/qr', requireKeyOrBasic, async (req, res) => {
    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({ status: gateway.status, qr: gateway.qr });
    }
    res.send(await renderQrPage(gateway));
  });

  // Authentication runs before body parsing so strangers cannot make us buffer 25 MB.
  app.use(requireKey, express.json({ limit: bodyLimit }));

  const sendMessage = async (req, res) => {
    const { phone, message } = req.body ?? {};
    res.json({ success: true, ...(await gateway.sendText(phone, message)) });
  };
  app.post('/messages', sendMessage);
  app.post('/send-message', sendMessage);

  app.post('/messages/media', async (req, res) => {
    const { phone, ...media } = req.body ?? {};
    res.json({ success: true, ...(await gateway.sendMedia(phone, media)) });
  });

  app.get('/messages/:id/media', async (req, res) => {
    res.json({ success: true, ...(await gateway.getMedia(req.params.id)) });
  });

  app.post('/logout', async (req, res) => {
    await gateway.logout();
    res.json({ success: true });
  });

  app.use(() => {
    throw new GatewayError(404, 'not_found', 'No such endpoint.');
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    // body-parser errors (bad JSON, too large) carry a 4xx status and `expose`.
    const safe = error instanceof GatewayError || error.expose === true;
    if (!safe) console.error(`${req.method} ${req.path} failed:`, error);
    res.status(safe ? error.status : 500).json({
      success: false,
      error: safe ? error.message : 'Internal error. Check the gateway logs.',
      code: safe ? error.code || error.type || 'bad_request' : 'internal_error',
    });
  });

  return app;
}

async function renderQrPage(gateway) {
  let content = '<h1>Starting WhatsApp…</h1><p>This page refreshes by itself.</p>';
  if (gateway.status === 'ready') {
    content = '<h1>WhatsApp is connected</h1><p>Your CRM can send and receive messages.</p>';
  } else if (gateway.qr) {
    const image = await QRCode.toDataURL(gateway.qr, { width: 300 });
    content = `<h1>Link your phone</h1><p>WhatsApp → Linked devices → Link a device</p><img src="${image}" width="300" height="300" alt="WhatsApp login QR code">`;
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="refresh" content="10"><title>WhatsApp gateway</title>
<body style="font-family:system-ui,sans-serif;text-align:center;margin:3rem 1rem">${content}</body></html>`;
}

module.exports = { createApp };
