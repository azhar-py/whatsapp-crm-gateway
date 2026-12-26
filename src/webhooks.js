'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');

function signPayload(secret, timestamp, body) {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/**
 * For the receiving side. `body` must be the raw request body, not re-serialised JSON.
 * Rejects old timestamps so a captured request cannot be replayed later.
 */
function verifyWebhook({ secret, timestamp, signature, body, toleranceSeconds = 300 }) {
  if (!secret || !timestamp || !signature) return false;
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!(age <= toleranceSeconds)) return false;
  const expected = Buffer.from(signPayload(secret, timestamp, body));
  const actual = Buffer.from(String(signature));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Posts events to the CRM with retries. The queue is in memory: events still
 * pending when the process exits are lost. Emits `failed` (envelope, error).
 */
class WebhookDispatcher extends EventEmitter {
  constructor({ url, secret, maxAttempts = 5, retryBaseMs = 1000, timeoutMs = 10_000, maxPending = 1000 }) {
    super();
    const { protocol, username, password } = new URL(url);
    if (!/^https?:$/.test(protocol)) throw new Error('Webhook URL must use http or https.');
    // fetch rejects these with an error that repeats the URL, which would log the password.
    if (username || password) throw new Error('Webhook URL must not contain a username or password.');
    if (!secret) throw new Error('A webhook secret is required.');
    Object.assign(this, { url, secret, maxAttempts, retryBaseMs, timeoutMs, maxPending });
    this.pending = 0;
  }

  /** Resolves true once delivered, false once given up. Never rejects. */
  async deliver(envelope) {
    if (this.pending >= this.maxPending) {
      this.emit('failed', envelope, new Error('Webhook queue is full.'));
      return false;
    }
    this.pending++;
    try {
      const body = JSON.stringify(envelope);
      let lastError;
      for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
        if (attempt > 0) await sleep(this.retryBaseMs * 4 ** (attempt - 1));
        try {
          const status = await this.#post(envelope, body);
          if (status >= 200 && status < 300) return true;
          lastError = new Error(`Webhook responded with HTTP ${status}.`);
          // Other 4xx mean the request itself is wrong; repeating it cannot help.
          if (status < 500 && status !== 408 && status !== 429) break;
        } catch (error) {
          lastError = error;
        }
      }
      this.emit('failed', envelope, lastError);
      return false;
    } finally {
      this.pending--;
    }
  }

  async #post(envelope, body) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await fetch(this.url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: {
        'content-type': 'application/json',
        'x-webhook-id': envelope.id,
        'x-webhook-timestamp': timestamp,
        'x-webhook-signature': signPayload(this.secret, timestamp, body),
      },
      body,
    });
    await response.body?.cancel();
    return response.status;
  }
}

module.exports = { WebhookDispatcher, signPayload, verifyWebhook };
