# whatsapp-crm-gateway

[![CI](https://github.com/azhar-py/whatsapp-crm-gateway/actions/workflows/ci.yml/badge.svg)](https://github.com/azhar-py/whatsapp-crm-gateway/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Connect WhatsApp to any CRM.** Run the gateway on your own server, link your phone with a QR
code, and your CRM can send and receive WhatsApp messages over plain HTTP.

![Your CRM sends messages to the gateway over REST, and customer replies come back as signed webhooks](docs/integration.svg)

> **Unofficial.** This project is not affiliated with WhatsApp or Meta. It automates WhatsApp Web
> through [whatsapp-web.js](https://github.com/pedroslopez/whatsapp-web.js), which WhatsApp does not
> support, and your number can be banned. Only message people who expect to hear from you. For
> critical or high-volume messaging, use Meta's official WhatsApp Business Platform.

**Contents:** [Features](#features) · [Install](#install) · [Send messages](#send-messages) ·
[Postman](#try-it-in-postman) · [Receive messages](#receive-messages) · [Connect your CRM](#connect-your-crm) ·
[REST API](#rest-api) · [Webhooks](#webhooks) · [Settings](#settings) ·
[Production](#run-it-in-production) · [Troubleshooting](#troubleshooting) ·
[Contact](#need-another-feature)

## Features

- Send text, images, PDFs and other files
- Receive customer messages with their phone number and name
- Download files that customers send
- Track messages as sent, delivered and read
- Signed webhooks with automatic retries
- Reconnects by itself and stays linked after a restart
- Groups are ignored unless you turn them on
- Works as a command, a REST API or a Node.js library

## Install

You need [Node.js](https://nodejs.org) 20.12 or newer and a phone with WhatsApp.

**1. Create a folder with a `.env` file**

```ini
API_KEY=paste-a-long-random-value
WEBHOOK_URL=https://your-crm.example/webhooks/whatsapp
WEBHOOK_SECRET=paste-another-long-random-value
```

Run `openssl rand -hex 32` once for each random value. Leave out both `WEBHOOK_` lines if you only
want to send.

**2. Start the gateway in that folder**

```bash
npx whatsapp-crm-gateway
```

Or run it from source:

```bash
git clone https://github.com/azhar-py/whatsapp-crm-gateway.git
cd whatsapp-crm-gateway
npm install
cp .env.example .env   # then fill in API_KEY
npm start
```

**3. Link your phone**

Scan the QR code in the terminal, or open `http://localhost:3000/qr` and enter your API key as the
password (any username). On your phone, go to **WhatsApp → Linked devices → Link a device**.

<img src="docs/qr-page.png" alt="The /qr page showing a WhatsApp login QR code" width="420">

**4. Check the connection**

```bash
curl http://localhost:3000/status
# {"connected":true,"status":"ready"}
```

## Send messages

**curl**

```bash
curl -X POST http://localhost:3000/messages \
  -H "x-api-key: YOUR_API_KEY" -H "content-type: application/json" \
  -d '{"phone": "+923001234567", "message": "Hello from the CRM"}'
```

**Node.js**

```js
const response = await fetch('http://localhost:3000/messages', {
  method: 'POST',
  headers: { 'x-api-key': process.env.API_KEY, 'content-type': 'application/json' },
  body: JSON.stringify({ phone: '+923001234567', message: 'Your order has shipped.' }),
});
console.log(await response.json());
```

**PHP**

```php
$request = curl_init('http://localhost:3000/messages');
curl_setopt_array($request, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['x-api-key: ' . getenv('API_KEY'), 'content-type: application/json'],
    CURLOPT_POSTFIELDS => json_encode(['phone' => '+923001234567', 'message' => 'Your order has shipped.']),
]);
$result = json_decode(curl_exec($request), true);
```

**Python**

```python
import json, os, urllib.request

request = urllib.request.Request(
    "http://localhost:3000/messages",
    data=json.dumps({"phone": "+923001234567", "message": "Your order has shipped."}).encode(),
    headers={"x-api-key": os.environ["API_KEY"], "content-type": "application/json"},
)
result = json.load(urllib.request.urlopen(request))
```

**Send a file**

```js
const { readFile } = require('node:fs/promises');

await fetch('http://localhost:3000/messages/media', {
  method: 'POST',
  headers: { 'x-api-key': process.env.API_KEY, 'content-type': 'application/json' },
  body: JSON.stringify({
    phone: '+923001234567',
    data: await readFile('invoice.pdf', 'base64'),
    mimetype: 'application/pdf',
    filename: 'invoice.pdf',
    caption: 'Your invoice',
  }),
});
```

## Try it in Postman

1. Download [`docs/postman_collection.json`](docs/postman_collection.json) and import it into Postman.
2. In the collection's **Variables** tab, set `baseUrl`, `apiKey` and `phone` (use your own number).
3. Open **Messages → Send text** and press **Send**.

To test your CRM without WhatsApp, set `webhookUrl` and `webhookSecret`, then send **Simulate
message.received**. It posts a correctly signed event to your endpoint.

Send requests one at a time. Running the whole collection sends real messages and then unlinks
your phone.

## Receive messages

The gateway sends a `POST` to your `WEBHOOK_URL` for every customer message. Always check the
signature first, so nobody else can post fake messages into your CRM. `x-webhook-signature` is
`sha256=` plus the hex HMAC-SHA256 of `<x-webhook-timestamp>.<raw body>` using `WEBHOOK_SECRET`.

**Node.js:** use `verifyWebhook`, as in the complete
[`examples/crm-receiver.js`](examples/crm-receiver.js).

**PHP**

```php
$body = file_get_contents('php://input');
$time = $_SERVER['HTTP_X_WEBHOOK_TIMESTAMP'] ?? '';
$expected = 'sha256=' . hash_hmac('sha256', "$time.$body", getenv('WEBHOOK_SECRET'));
$valid = hash_equals($expected, $_SERVER['HTTP_X_WEBHOOK_SIGNATURE'] ?? '')
    && abs(time() - (int) $time) <= 300;

if (!$valid) {
    http_response_code(401);
    exit;
}

$event = json_decode($body, true);
if ($event['event'] === 'message.received') {
    // Find the contact by $event['data']['phone'], then save $event['data']['body'].
}
http_response_code(204);
```

**Python**

```python
import hashlib, hmac, time

def is_valid(secret: str, timestamp: str, signature: str, body: bytes) -> bool:
    if not timestamp.isdigit() or abs(time.time() - int(timestamp)) > 300:
        return False
    digest = hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest("sha256=" + digest, signature)
```

## Connect your CRM

There is no CRM-specific plugin to install. Any system that can call a URL and receive one works,
either directly or through a small script or an automation tool in between.

| In your CRM | Use |
| --- | --- |
| New lead arrives: send a welcome message | `POST /messages` |
| Invoice created: send the PDF | `POST /messages/media` |
| Customer writes: find or create the contact | `message.received`, match on `data.phone` |
| Customer sends a photo or document (`hasMedia`) | `GET /messages/:id/media` |
| Show delivery and read status | `message.ack`, match on the `id` returned when you sent it |
| Warn the team that WhatsApp is offline | `session.disconnected` |

## REST API

Send your key as `x-api-key: KEY` or `Authorization: Bearer KEY`.

| Method and path | Body | Purpose |
| --- | --- | --- |
| `GET /health` | | Process is up (no key) |
| `GET /status` | | `{ connected, status }` (no key) |
| `GET /qr` | | QR page, or JSON with `Accept: application/json` |
| `POST /messages` | `phone`, `message` | Send text |
| `POST /messages/media` | `phone`, `data` (base64), `mimetype`, `filename?`, `caption?` | Send a file, up to 25 MB of JSON |
| `GET /messages/:id/media` | | Download a received file as base64 (URL-encode the id) |
| `POST /logout` | | Unlink the phone and show a new QR |

`phone` needs the country code. A successful send returns `{ success, id, to, timestamp }`.
Errors return `{ success: false, error, code }`:

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_phone`, `invalid_message`, `invalid_media` | Fix the request |
| 401 | `unauthorized` | Wrong or missing key |
| 422 | `not_on_whatsapp` | That number has no WhatsApp account |
| 503 | `not_connected` | No phone linked yet |

## Webhooks

Every event is a `POST` with this shape:

```json
{
  "id": "5b0c9a52-8a43-4f0c-9d51-2f1f6f0f7a11",
  "event": "message.received",
  "timestamp": "2026-01-01T10:00:00.000Z",
  "data": {
    "messageId": "false_923001234567@c.us_3EB0...",
    "from": "923001234567@c.us",
    "to": "14155550100@c.us",
    "author": null,
    "phone": "+923001234567",
    "name": "Sara",
    "isGroup": false,
    "type": "chat",
    "body": "Is this still available?",
    "hasMedia": false,
    "sentAt": 1767261600
  }
}
```

Match contacts on `phone`. It is `null` when WhatsApp hides the number; reply to `from` instead.

| Event | `data` |
| --- | --- |
| `message.received` | As above |
| `message.ack` | For messages sent through the gateway since it started: `messageId`, `to`, `status`: `sent`, `delivered`, `read`, `played`, `pending`, `error` |
| `session.ready` | |
| `session.disconnected` | `reason` |

**Delivery.** Reply with any 2xx within 10 seconds. Timeouts, 408, 429 and 5xx are tried up to
5 times. Events can arrive twice or out of order, so ignore repeated `id`s. The queue is in
memory: undelivered events are lost if the gateway stops.

## Settings

| Variable | Default | |
| --- | --- | --- |
| `API_KEY` | | Required, at least 16 characters |
| `PORT`, `HOST` | `3000`, `0.0.0.0` | Use `HOST=127.0.0.1` behind a reverse proxy |
| `WEBHOOK_URL`, `WEBHOOK_SECRET` | | Set both to receive events |
| `FORWARD_GROUPS` | `false` | Also forward group messages |
| `DATA_PATH` | `./.wwebjs_auth` | Session folder. Keep it private and persistent |
| `SESSION_ID` | | Names the session when several share `DATA_PATH` |
| `CHROME_PATH` | Puppeteer's Chrome | Use an installed Chrome or Chromium |
| `CHROME_NO_SANDBOX` | `false` | `true` if Chrome cannot start its sandbox (Docker, root) |

One process serves one WhatsApp account. For more, run more processes with their own `PORT` and
`SESSION_ID`.

## Run it in production

Keep it running with [PM2](https://pm2.keymetrics.io), from the folder that holds your `.env`:

```bash
npm install -g pm2 whatsapp-crm-gateway
pm2 start "$(npm root -g)/whatsapp-crm-gateway/bin/cli.js" --name whatsapp --kill-timeout 10000
pm2 save
```

- Set `HOST=127.0.0.1` and put Nginx or Caddy with HTTPS in front.
- Allow request bodies of 25 MB in the proxy if you send files.
- Back up the session folder privately, or be ready to scan the QR code again.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `API_KEY must be at least 16 characters` | Set `API_KEY` in `.env`, and start from the folder that contains it |
| Chrome does not start on a server or in Docker | Set `CHROME_NO_SANDBOX=true`, or `CHROME_PATH` to an installed Chrome |
| `Could not find Chrome` | Set `CHROME_PATH=/usr/bin/google-chrome` |
| `503 not_connected` | Open `/qr` and scan the code |
| `400 invalid_phone` | Include the country code: `+923001234567`, not `03001234567` |
| No webhooks arrive | Check the gateway log for `was not delivered`, and that `WEBHOOK_URL` is reachable from the server |

## Use as a library

```js
const { WhatsAppGateway } = require('whatsapp-crm-gateway');

const gateway = new WhatsAppGateway({
  filter: (message) => message.from.endsWith('@c.us') && message.type === 'chat',
});
gateway.on('qr', (qr) => console.log(qr));
gateway.on('warning', console.error);
gateway.on('event', async ({ event, data }) => {
  if (event === 'message.received') await gateway.sendText(data.from, 'Thanks, we will reply soon.');
});
gateway.start();
```

`createApp({ gateway, apiKey })` returns the REST API as an Express app you can mount in your own.

## Security

Serve it over HTTPS and treat the session folder like a password. See [SECURITY.md](SECURITY.md).

## Need another feature?

Ask! [Open an issue](https://github.com/azhar-py/whatsapp-crm-gateway/issues/new) and describe what
your CRM needs. Bug reports and pull requests are welcome too; see [CONTRIBUTING.md](CONTRIBUTING.md).

**Azhar Khan** · [GitHub](https://github.com/azhar-py)

## License

[MIT](LICENSE)
