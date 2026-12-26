# Security

Please report vulnerabilities privately through the repository's security
advisories, not in a public issue.

Operators should know:

- The session folder (`.wwebjs_auth`) is a logged-in WhatsApp account. Anyone who
  copies it can read and send your messages. Never commit, share or publish it.
- Anyone with `API_KEY` can send messages as you. Serve the API over HTTPS.
- Leaked something? Remove the device in WhatsApp > Linked devices and change `API_KEY`.
