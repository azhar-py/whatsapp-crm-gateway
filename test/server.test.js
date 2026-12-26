'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, GatewayError } = require('../src');

const KEY = 'test-key-0123456789';
const gateway = {
  status: 'awaiting_scan',
  qr: 'QR-DATA',
  async sendText(phone, message) {
    if (message === 'boom') throw new Error('secret internals');
    if (!phone) throw new GatewayError(400, 'invalid_phone', 'bad phone');
    return { id: 'm1', to: phone, timestamp: 1 };
  },
  async sendMedia(phone, media) { return { id: 'm2', to: phone, timestamp: media.data.length }; },
  async getMedia(id) { return { data: id, mimetype: 'a/b', filename: null }; },
  async logout() {},
};
let server, base;
test.before(async () => {
  server = createApp({ gateway, apiKey: KEY }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const call = (path, { key = KEY, body, headers, ...rest } = {}) =>
  fetch(base + path, {
    ...rest,
    headers: { ...(key && { 'x-api-key': key }), 'content-type': 'application/json', ...headers },
    body: body && (typeof body === 'string' ? body : JSON.stringify(body)),
  });
const basic = (key) => ({ authorization: `Basic ${Buffer.from(`admin:${key}`).toString('base64')}` });

test('refuses missing or weak API keys', () => {
  assert.throws(() => createApp({ gateway }), /API_KEY/);
  assert.throws(() => createApp({ gateway, apiKey: 'default_secret' }), /API_KEY/);
});

test('protects everything except health and status', async () => {
  assert.equal((await call('/health', { key: null })).status, 200);
  assert.deepEqual(await (await call('/status', { key: null })).json(), { connected: false, status: 'awaiting_scan' });
  for (const [method, path] of [['GET', '/qr'], ['POST', '/messages'], ['POST', '/send-message'], ['POST', '/messages/media'], ['GET', '/messages/x/media'], ['POST', '/logout']]) {
    assert.equal((await call(path, { method, key: null })).status, 401, path);
    assert.equal((await call(path, { method, key: 'wrong' })).status, 401, path);
  }
});

test('Basic auth opens the QR page only', async () => {
  const page = await call('/qr', { key: null, headers: { ...basic(KEY), accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /data:image\/png/);
  assert.equal((await call('/qr', { key: null, headers: basic('wrong') })).status, 401);
  assert.equal((await call('/logout', { method: 'POST', key: null, headers: basic(KEY) })).status, 401);
});

test('sends through the new and the legacy route, and with a Bearer key', async () => {
  const body = { phone: '923001234567', message: 'hi' };
  for (const path of ['/messages', '/send-message']) {
    assert.deepEqual(await (await call(path, { method: 'POST', body })).json(), { success: true, id: 'm1', to: '923001234567', timestamp: 1 });
  }
  const bearer = await call('/messages', { method: 'POST', key: null, body, headers: { authorization: `Bearer ${KEY}` } });
  assert.equal(bearer.status, 200);
});

test('accepts large media and downloads it', async () => {
  const data = 'A'.repeat(2_000_000);
  const sent = await (await call('/messages/media', { method: 'POST', body: { phone: '1', data, mimetype: 'a/b' } })).json();
  assert.equal(sent.timestamp, data.length);
  assert.equal((await (await call('/messages/abc/media')).json()).data, 'abc');
});

test('returns clean errors', async (t) => {
  t.mock.method(console, 'error', () => {});
  assert.equal((await call('/messages', { method: 'POST' })).status, 400);
  assert.equal((await call('/messages', { method: 'POST', body: '{bad' })).status, 400);
  assert.equal((await call('/nope')).status, 404);
  const res = await call('/messages', { method: 'POST', body: { phone: '1', message: 'boom' } });
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /secret internals/);
});
