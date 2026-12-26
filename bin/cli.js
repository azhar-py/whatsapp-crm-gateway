#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const QRCode = require('qrcode');
const { WhatsAppGateway, WebhookDispatcher, createApp } = require('../src');
const { version } = require('../package.json');

const HELP = `whatsapp-crm-gateway ${version}

Usage: whatsapp-crm-gateway [--help] [--version]

Settings come from environment variables or a .env file in the current folder:
  API_KEY          Required. At least 16 characters.
  PORT             Default 3000.
  HOST             Default 0.0.0.0. Use 127.0.0.1 behind a reverse proxy.
  WEBHOOK_URL      Where to POST WhatsApp events.
  WEBHOOK_SECRET   Required with WEBHOOK_URL. Signs each request.
  FORWARD_GROUPS   "true" to forward group messages too.
  DATA_PATH        Session folder. Default ./.wwebjs_auth
  SESSION_ID       Session name, to keep several accounts in one DATA_PATH.
  CHROME_PATH      Use an installed Chrome or Chromium.
  CHROME_NO_SANDBOX  "true" if Chrome cannot use its sandbox (Docker, root).
`;

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) return console.log(HELP);
  if (process.argv.includes('--version') || process.argv.includes('-v')) return console.log(version);
  if (fs.existsSync('.env')) process.loadEnvFile('.env');
  const env = process.env;

  const gateway = new WhatsAppGateway({
    dataPath: env.DATA_PATH,
    sessionId: env.SESSION_ID,
    chromePath: env.CHROME_PATH,
    noSandbox: env.CHROME_NO_SANDBOX === 'true',
    forwardGroups: env.FORWARD_GROUPS === 'true',
  });
  const app = createApp({ gateway, apiKey: env.API_KEY });

  if (env.WEBHOOK_URL) {
    const webhook = new WebhookDispatcher({ url: env.WEBHOOK_URL, secret: env.WEBHOOK_SECRET });
    gateway.on('event', (event) => webhook.deliver(event));
    webhook.on('failed', (event, error) =>
      console.error(`Webhook ${event.event} (${event.id}) was not delivered: ${error.message}`));
  }

  gateway.on('warning', (error) => console.error(error.message));
  gateway.on('event', ({ event }) => event.startsWith('session.') && console.log(event));
  gateway.on('qr', async (qr) => {
    console.log('Scan with WhatsApp > Linked devices, or open /qr in a browser:');
    console.log(await QRCode.toString(qr, { type: 'terminal', small: true }));
  });

  const port = Number(env.PORT || 3000);
  const server = app.listen(port, env.HOST || '0.0.0.0', (error) => {
    if (error) return fail(error);
    console.log(`WhatsApp CRM gateway listening on port ${port}`);
    gateway.start();
  });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    server.close();
    await gateway.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function fail(error) {
  console.error(`Cannot start: ${error.message}`);
  process.exit(1);
}

main().catch(fail);
