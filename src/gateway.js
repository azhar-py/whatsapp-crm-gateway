'use strict';

const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { GatewayError } = require('./errors');
const { defaultFilter } = require('./filter');

const ACK_NAMES = { '-1': 'error', 0: 'pending', 1: 'sent', 2: 'delivered', 3: 'read', 4: 'played' };
const MAX_TRACKED_IDS = 10_000;
const CHAT_ID = /^[\w.-]+@(c\.us|g\.us|lid)$/;

function defaultClientFactory({ dataPath, sessionId, chromePath, noSandbox }) {
  // Loaded lazily so tests and custom factories do not need a browser.
  const { Client, LocalAuth } = require('whatsapp-web.js');
  return new Client({
    authStrategy: new LocalAuth({ dataPath, clientId: sessionId }),
    puppeteer: {
      headless: true,
      executablePath: chromePath || undefined,
      args: [
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--disable-gpu',
        ...(noSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
      ],
    },
  });
}

/**
 * Owns one WhatsApp session. Emits:
 *  - `event`: { id, event, timestamp, data } for everything a CRM may care about
 *  - `qr`: raw QR string while waiting to be linked
 *  - `warning`: Error for problems the gateway recovers from
 */
class WhatsAppGateway extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.status = 'stopped';
    this.qr = null;
    this.client = null;
    this.retryBaseMs = options.retryBaseMs ?? 5000;
    this.attempt = 0;
    this.retryTimer = null;
    this.stopping = false;
    this.sentIds = new Set();
    this.sending = new Set();
    this.filter = options.filter || ((m) => defaultFilter(m, options));
    this.clientFactory = options.clientFactory || defaultClientFactory;
  }

  /** Starts connecting. Startup failures are retried, so this never rejects for them. */
  async start() {
    if (this.status !== 'stopped') return;
    this.stopping = false;
    await this.#connect();
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    await this.#dispose();
    this.status = 'stopped';
  }

  async sendText(to, text) {
    if (typeof text !== 'string' || !text.trim()) {
      throw new GatewayError(400, 'invalid_message', '"message" must be a non-empty string.');
    }
    return this.#send(to, text);
  }

  async sendMedia(to, { data, mimetype, filename, caption } = {}) {
    if (typeof data !== 'string' || !data || typeof mimetype !== 'string' || !/^[\w.+-]+\/[\w.+-]+/.test(mimetype)) {
      throw new GatewayError(400, 'invalid_media', '"data" (base64) and "mimetype" are required.');
    }
    const { MessageMedia } = require('whatsapp-web.js');
    return this.#send(to, new MessageMedia(mimetype, data, filename), { caption });
  }

  /** Downloads an attachment. Returns { data, mimetype, filename }. */
  async getMedia(messageId) {
    this.#assertReady();
    const message = await this.client.getMessageById(messageId).catch(() => null);
    const media = message?.hasMedia ? await message.downloadMedia() : null;
    if (!media) throw new GatewayError(404, 'media_not_found', 'No downloadable media for that message.');
    return { data: media.data, mimetype: media.mimetype, filename: media.filename || null };
  }

  /** Unlinks the phone and deletes the saved session, then waits for a new QR scan. */
  async logout() {
    this.#assertReady();
    const client = this.client;
    this.status = 'connecting';
    client.removeAllListeners();
    try {
      await client.logout();
      this.#publish('session.disconnected', { reason: 'LOGOUT' });
    } finally {
      await this.#dispose();
      // Not awaited: launching a browser is slow and #connect handles its own errors.
      this.#connect();
    }
  }

  #assertReady() {
    if (this.status !== 'ready') {
      throw new GatewayError(503, 'not_connected', 'WhatsApp is not connected. Open /qr to link a phone.');
    }
  }

  async #send(to, content, options) {
    const target = parseRecipient(to);
    this.#assertReady();
    let chatId = target;
    if (target.endsWith('@c.us')) {
      const known = await this.client.getNumberId(target);
      if (!known) {
        throw new GatewayError(422, 'not_on_whatsapp', 'That phone number is not registered on WhatsApp.');
      }
      chatId = known._serialized;
    }
    const sending = this.client.sendMessage(chatId, content, options).then((message) => {
      this.#trackSent(message?.id?._serialized);
      return message;
    });
    this.sending.add(sending);
    const sent = await sending.finally(() => this.sending.delete(sending));
    return { id: sent?.id?._serialized ?? null, to: chatId, timestamp: sent?.timestamp ?? null };
  }

  #trackSent(id) {
    if (!id) return;
    this.sentIds.add(id);
    if (this.sentIds.size > MAX_TRACKED_IDS) this.sentIds.delete(this.sentIds.values().next().value);
  }

  async #connect() {
    if (this.stopping) return;
    this.status = 'connecting';
    this.qr = null;
    let client;
    try {
      client = this.clientFactory(this.options);
      this.client = client;
      this.#listen(client);
      const onPageError = (error) => {
        if (this.client !== client) return;
        this.emit('warning', new Error(`WhatsApp page failed: ${error?.message ?? error}`, { cause: error }));
        this.#reconnect();
      };
      watchPage(client, (page) => {
        guardNavigation(page, onPageError);
        page.on('load', () => this.#leaveLoginPage(client, page).catch(onPageError));
      });
      await client.initialize();
      // stop() ran while the browser was still launching, so close it now.
      if (this.client !== client) await client.destroy();
    } catch (error) {
      if (client && this.client !== client) return client.destroy().catch(() => {});
      this.emit('warning', new Error(`WhatsApp failed to start: ${error?.message ?? error}`, { cause: error }));
      await this.#reconnect();
    }
  }

  #listen(client) {
    const on = (name, handler) =>
      client.on(name, (...args) => {
        if (this.client !== client) return;
        Promise.resolve()
          .then(() => handler(...args))
          .catch((error) => this.emit('warning', error));
      });

    on('qr', (qr) => {
      this.status = 'awaiting_scan';
      this.qr = qr;
      this.emit('qr', qr);
    });
    on('ready', () => {
      this.status = 'ready';
      this.qr = null;
      this.attempt = 0;
      this.#publish('session.ready', {});
    });
    on('auth_failure', (reason) => this.emit('warning', new Error(`Authentication failed: ${reason}`)));
    on('disconnected', async (reason) => {
      this.status = 'connecting';
      this.qr = null;
      this.#publish('session.disconnected', { reason: String(reason) });
      await this.#reconnect({ clearSession: reason === 'LOGOUT' });
    });
    on('message', async (message) => {
      if (!(await this.filter(message))) return;
      this.#publish('message.received', await this.#describe(client, message));
    });
    on('message_ack', async (message, ack) => {
      // Acks also arrive for private messages typed on the phone. Report only our own.
      // An ack can beat the send result that tells us the id, so let sends finish first.
      if (!this.sentIds.has(message.id._serialized)) await Promise.allSettled([...this.sending]);
      if (!this.sentIds.has(message.id._serialized)) return;
      this.#publish('message.ack', {
        messageId: message.id._serialized,
        to: message.to,
        status: ACK_NAMES[ack] ?? 'unknown',
      });
    });
  }

  async #describe(client, message) {
    const isGroup = message.from.endsWith('@g.us');
    const sender = isGroup ? message.author || '' : message.from;
    return {
      messageId: message.id._serialized,
      from: message.from,
      to: message.to,
      author: isGroup ? sender : null,
      phone: await resolvePhone(client, sender),
      name: message._data?.notifyName ?? null,
      isGroup,
      type: message.type,
      body: message.body,
      hasMedia: Boolean(message.hasMedia),
      sentAt: message.timestamp,
    };
  }

  /**
   * WhatsApp redirects some browsers to a newer /login/ page that whatsapp-web.js cannot
   * drive. The choice is stored in a cookie, so retrying alone never helps. The linked
   * account lives in IndexedDB, not in cookies, and is unaffected.
   */
  async #leaveLoginPage(client, page) {
    if (this.client !== client || !new URL(page.url()).pathname.startsWith('/login')) return;
    const context = page.browserContext();
    await context.deleteCookie(...(await context.cookies()));
    this.emit('warning', new Error('WhatsApp served an unsupported login page. Retrying with fresh cookies.'));
    await this.#reconnect();
  }

  async #reconnect({ clearSession = false } = {}) {
    const client = this.client;
    await this.#dispose();
    // The library also tries this, but while Chrome is still writing to the folder.
    if (clearSession) {
      await client?.authStrategy?.logout().catch((error) => this.emit('warning', error));
    }
    if (this.stopping || this.retryTimer) return;
    this.status = 'connecting';
    const delay = Math.min(this.retryBaseMs * 2 ** this.attempt++, 5 * 60_000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.#connect();
    }, delay);
  }

  async #dispose() {
    const client = this.client;
    this.client = null;
    this.qr = null;
    if (!client) return;
    try {
      await client.destroy();
    } catch (error) {
      this.emit('warning', new Error(`Could not close WhatsApp cleanly: ${error.message}`, { cause: error }));
    }
  }

  #publish(event, data) {
    this.emit('event', { id: randomUUID(), event, timestamp: new Date().toISOString(), data });
  }
}

/** Calls onPage as soon as the library assigns its browser page, before it is used. */
function watchPage(client, onPage) {
  let page = client.pupPage;
  if (page) onPage(page);
  Object.defineProperty(client, 'pupPage', {
    configurable: true,
    enumerable: true,
    get: () => page,
    set(next) {
      if (next && next !== page) onPage(next);
      page = next;
    },
  });
}

/**
 * whatsapp-web.js re-injects itself from an async `framenavigated` listener. Nothing
 * awaits that listener, so a failure there would be an unhandled rejection and end the
 * process.
 */
function guardNavigation(page, onError) {
  const on = page.on;
  page.on = function guardedOn(event, handler) {
    if (event !== 'framenavigated') return on.call(page, event, handler);
    return on.call(page, event, async (...args) => {
      try {
        await handler(...args);
      } catch (error) {
        onError(error);
      }
    });
  };
}

/** Accepts "+92 300 1234567", 923001234567, or a WhatsApp chat id. */
function parseRecipient(to) {
  const value = typeof to === 'number' ? String(to) : to;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (CHAT_ID.test(trimmed)) return trimmed;
    if (/^\+?[\d\s().-]+$/.test(trimmed)) {
      const digits = trimmed.replace(/\D/g, '');
      // E.164 numbers are at most 15 digits and never start with 0.
      if (/^[1-9]\d{6,14}$/.test(digits)) return `${digits}@c.us`;
    }
  }
  throw new GatewayError(400, 'invalid_phone', '"phone" must include the country code, e.g. +923001234567.');
}

/** WhatsApp may hide the sender behind an "@lid" id; CRMs need the real number. */
async function resolvePhone(client, id) {
  let phoneId = id;
  if (id.endsWith('@lid')) {
    try {
      const [contact] = await client.getContactLidAndPhone([id]);
      phoneId = contact?.pn ?? '';
    } catch {
      return null;
    }
  }
  return phoneId.endsWith('@c.us') ? `+${phoneId.split('@')[0]}` : null;
}

module.exports = { WhatsAppGateway, parseRecipient };
