'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebhookDispatcher, signPayload, verifyWebhook } = require('../src');

const secret = 's3cret';
async function receiver(t, statuses) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ headers: req.headers, body });
    res.writeHead(statuses[requests.length - 1] ?? 200).end();
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  return { requests, url: `http://127.0.0.1:${server.address().port}` };
}
const event = { id: 'e1', event: 'message.received', data: { body: 'سلام 👋' } };

test('delivers a signed event the receiver can verify', async (t) => {
  const { requests, url } = await receiver(t, [200]);
  assert.equal(await new WebhookDispatcher({ url, secret }).deliver(event), true);
  const [{ headers, body }] = requests;
  const input = { secret, timestamp: headers['x-webhook-timestamp'], signature: headers['x-webhook-signature'], body: Buffer.from(body) };
  assert.equal(verifyWebhook(input), true);
  assert.equal(verifyWebhook({ ...input, body: `${body} ` }), false);
  assert.equal(verifyWebhook({ ...input, secret: 'other' }), false);
  assert.equal(headers['x-webhook-id'], 'e1');
});

test('rejects replayed and incomplete signatures', () => {
  const old = String(Math.floor(Date.now() / 1000) - 3600);
  assert.equal(verifyWebhook({ secret, timestamp: old, signature: signPayload(secret, old, 'x'), body: 'x' }), false);
  assert.equal(verifyWebhook({ secret, timestamp: 'abc', signature: signPayload(secret, 'abc', 'x'), body: 'x' }), false);
  assert.equal(verifyWebhook({ secret, body: 'x' }), false);
});

test('retries server errors, gives up on client errors', async (t) => {
  const flaky = await receiver(t, [500, 429, 200]);
  assert.equal(await new WebhookDispatcher({ url: flaky.url, secret, retryBaseMs: 1 }).deliver(event), true);
  assert.equal(flaky.requests.length, 3);

  const broken = await receiver(t, [400]);
  const hook = new WebhookDispatcher({ url: broken.url, secret, retryBaseMs: 1 });
  const failures = [];
  hook.on('failed', (_event, error) => failures.push(error.message));
  assert.equal(await hook.deliver(event), false);
  assert.equal(broken.requests.length, 1);
  assert.match(failures[0], /400/);
});

test('validates its options and caps the queue', async () => {
  assert.throws(() => new WebhookDispatcher({ url: 'file:///x', secret }), /http/);
  assert.throws(() => new WebhookDispatcher({ url: 'http://x' }), /secret/);
  assert.throws(() => new WebhookDispatcher({ url: 'http://u:hunter2@x', secret }), (e) => !e.message.includes('hunter2'));
  assert.equal(await new WebhookDispatcher({ url: 'http://x', secret, maxPending: 0 }).deliver(event), false);
});
