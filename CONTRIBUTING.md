# Contributing

```bash
PUPPETEER_SKIP_DOWNLOAD=true npm ci
npm test
```

Tests use a fake WhatsApp client, so they need neither a phone nor a browser.
Please add a test with every behaviour change. Keep CRM-specific code out of
`src/`: integrations belong behind the webhook or in `examples/`.
