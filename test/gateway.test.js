'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { WhatsAppGateway } = require('../src');
const { parseRecipient } = require('../src/gateway');

class FakeClient extends EventEmitter {
  sent = [];
  destroyed = 0;
  async initialize() { if (this.failStart) throw new Error('no chrome'); }
  async destroy() { this.destroyed++; }
  async logout() { if (this.failLogout) throw new Error('page gone'); }
  async getNumberId(id) { return id.startsWith('1999') ? null : { _serialized: id }; }
  async sendMessage(to, content, options) {
    this.sent.push({ to, content, options });
    return { id: { _serialized: 'm1' }, timestamp: 5 };
  }
  async getContactLidAndPhone() { return [{ pn: '923001234567@c.us' }]; }
  async getMessageById() { return { hasMedia: true, downloadMedia: async () => ({ data: 'QQ==', mimetype: 'image/png' }) }; }
}

async function setup(options = {}, prepare = () => {}) {
  const clients = [];
  const events = [];
  const warnings = [];
  const gateway = new WhatsAppGateway({
    retryBaseMs: 1,
    clientFactory: () => {
      const c = new FakeClient();
      prepare(c, clients.length);
      clients.push(c);
      return c;
    },
    ...options,
  });
  gateway.on('event', (e) => events.push(e));
  gateway.on('warning', (e) => warnings.push(e));
  await gateway.start();
  return { gateway, clients, events, warnings };
}
const settle = () => new Promise((r) => setTimeout(r, 25));
const incoming = (from, extra = {}) => ({
  id: { _serialized: 'in1' }, from, to: 'me@c.us', type: 'chat', body: 'hi', hasMedia: false, timestamp: 9, ...extra,
});

test('normalises recipients', () => {
  for (const v of ['+92 300 123-4567', '923001234567', 923001234567, '923001234567@c.us']) {
    assert.equal(parseRecipient(v), '923001234567@c.us');
  }
  assert.equal(parseRecipient('120363@g.us'), '120363@g.us');
  for (const v of ['03001234567', '123', 'abc', '', null, undefined, {}, 'x@evil.com', '1'.repeat(16)]) {
    assert.throws(() => parseRecipient(v), { code: 'invalid_phone' });
  }
});

test('moves through qr, ready and sends', async () => {
  const { gateway, clients: [c] } = await setup();
  await assert.rejects(gateway.sendText('923001234567', 'x'), { status: 503 });
  c.emit('qr', 'QR');
  await settle();
  assert.equal(gateway.status, 'awaiting_scan');
  assert.equal(gateway.qr, 'QR');
  c.emit('ready');
  await settle();
  assert.equal(gateway.qr, null);
  assert.deepEqual(await gateway.sendText('923001234567', 'x'), { id: 'm1', to: '923001234567@c.us', timestamp: 5 });
  await assert.rejects(gateway.sendText('19995551234', 'x'), { status: 422 });
  await assert.rejects(gateway.sendText('923001234567', ' '), { status: 400 });
  await gateway.sendMedia('923001234567', { data: 'QQ==', mimetype: 'image/png', caption: 'c' });
  assert.equal(c.sent[1].content.mimetype, 'image/png');
  assert.equal(c.sent[1].options.caption, 'c');
  await assert.rejects(gateway.sendMedia('923001234567', { data: 'QQ==' }), { code: 'invalid_media' });
  assert.equal((await gateway.getMedia('in1')).data, 'QQ==');
});

test('forwards direct chats, resolves hidden numbers, skips groups and system notices', async () => {
  const { clients: [c], events } = await setup();
  c.emit('message', incoming('123@lid'));
  c.emit('message', incoming('1@g.us', { author: '2@c.us' }));
  c.emit('message', incoming('status@broadcast'));
  c.emit('message', incoming('2@c.us', { type: 'e2e_notification' }));
  c.emit('message', incoming('2@c.us', { type: 'notification_template' }));
  await settle();
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'message.received');
  assert.equal(events[0].data.phone, '+923001234567');
});

test('forwards groups when enabled and reports acks', async () => {
  const { gateway, clients: [c], events } = await setup({ forwardGroups: true });
  c.emit('message', incoming('1@g.us', { author: '2@c.us' }));
  c.emit('ready');
  await settle();
  // The ack arrives before sendMessage() resolves.
  c.sendMessage = async () => {
    c.emit('message_ack', { id: { _serialized: 'm1' }, to: 'x' }, 3);
    await settle();
    return { id: { _serialized: 'm1' }, timestamp: 5 };
  };
  await gateway.sendText('923001234567', 'x');
  c.emit('message_ack', { id: { _serialized: 'typed-on-phone' }, to: 'private' }, 3);
  await settle();
  const byName = Object.fromEntries(events.map((e) => [e.event, e.data]));
  assert.equal(byName['message.received'].phone, '+2');
  assert.equal(byName['message.received'].isGroup, true);
  assert.equal(byName['message.ack'].status, 'read');
  assert.equal(events.filter((e) => e.event === 'message.ack').length, 1);
});

test('reconnects after a startup failure and after a disconnect', async () => {
  const { gateway, clients, warnings } = await setup({}, (c, i) => { c.failStart = i === 0; });
  await settle();
  assert.equal(clients.length, 2);
  assert.match(warnings[0].message, /no chrome/);
  clients[1].emit('ready');
  await settle();
  clients[1].emit('disconnected', 'CONFLICT');
  await settle();
  assert.equal(clients.length, 3);
  assert.equal(clients[1].destroyed, 1);
  assert.equal(gateway.status, 'connecting');
});

test('a phone-side LOGOUT clears the session and starts a fresh client', async () => {
  let cleared = 0;
  const { gateway, clients } = await setup({}, (c) => { c.authStrategy = { logout: async () => { cleared++; } }; });
  clients[0].emit('disconnected', 'LOGOUT');
  await settle();
  assert.equal(cleared, 1);
  assert.equal(clients[0].destroyed, 1);
  assert.equal(clients.length, 2);
  clients[1].emit('qr', 'NEW');
  await settle();
  assert.equal(gateway.qr, 'NEW');
});

test('a failure while the page reloads reconnects instead of crashing', async () => {
  const { clients, warnings } = await setup({}, (c) => {
    // Like whatsapp-web.js, the page appears and is listened to during initialize().
    c.initialize = async () => {
      c.pupPage = new EventEmitter();
      c.pupPage.on('framenavigated', async () => { throw 'auth timeout'; });
    };
  });
  clients[0].pupPage.emit('framenavigated');
  await settle();
  assert.match(warnings[0].message, /auth timeout/);
  assert.equal(clients.length, 2);
});

test('leaves the unsupported login page by dropping its cookies', async () => {
  let deleted;
  const { clients, warnings } = await setup({}, (c, i) => {
    c.initialize = async () => {
      const page = new EventEmitter();
      page.url = () => `https://web.whatsapp.com/${i === 0 ? 'login/' : ''}`;
      page.browserContext = () => ({ cookies: async () => ['wa_ul'], deleteCookie: async (...all) => { deleted = all; } });
      c.pupPage = page;
      page.emit('load');
    };
  });
  await settle();
  assert.deepEqual(deleted, ['wa_ul']);
  assert.equal(clients.length, 2);
  assert.match(warnings[0].message, /unsupported login page/);
});

test('logout reconnects even when the library fails', async () => {
  const { gateway, clients } = await setup({}, (c, i) => { c.failLogout = i === 0; });
  clients[0].emit('ready');
  await settle();
  await assert.rejects(gateway.logout(), /page gone/);
  await settle();
  assert.equal(clients.length, 2);
});

test('stop during launch closes the browser and does not reconnect', async () => {
  let finish;
  const c = new FakeClient();
  c.initialize = () => new Promise((r) => { finish = r; });
  const gateway = new WhatsAppGateway({ clientFactory: () => c });
  const started = gateway.start();
  await gateway.stop();
  const before = c.destroyed;
  finish();
  await started;
  assert.equal(c.destroyed, before + 1);
  assert.equal(gateway.status, 'stopped');
});
