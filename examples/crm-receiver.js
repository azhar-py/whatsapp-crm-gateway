// A minimal CRM endpoint. Run: WEBHOOK_SECRET=... node examples/crm-receiver.js
const http = require('node:http');
// In your own project: require('whatsapp-crm-gateway')
const { verifyWebhook } = require('..');

const MAX_BYTES = 1024 * 1024;

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handle(req, res) {
  const timestamp = req.headers['x-webhook-timestamp'];
  const signature = req.headers['x-webhook-signature'];
  if (!timestamp || !signature) return res.writeHead(401, { connection: 'close' }).end();

  const body = await readBody(req);
  if (!body) return res.writeHead(413, { connection: 'close' }).end();
  if (!verifyWebhook({ secret: process.env.WEBHOOK_SECRET, timestamp, signature, body })) {
    return res.writeHead(401).end();
  }

  const { event, data } = JSON.parse(body);
  if (event === 'message.received') {
    // Replace with your CRM: find the contact by data.phone, then log data.body.
    console.log(`${data.phone} (${data.name}): ${data.body}`);
  }
  res.writeHead(204).end();
}

http.createServer((req, res) => {
  // Without this catch, a client that disconnects early would crash the process.
  handle(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  });
}).listen(4000, '127.0.0.1', () => console.log('CRM receiver on http://localhost:4000'));
