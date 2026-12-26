'use strict';

/** Notices WhatsApp generates itself; nobody typed them. */
const SYSTEM_TYPES = new Set([
  'e2e_notification',
  'notification',
  'notification_template',
  'group_notification',
  'broadcast_notification',
  'newsletter_notification',
  'gp2',
  'protocol',
  'debug',
]);

/**
 * Decides which inbound messages are forwarded to the CRM.
 * The default is private by design: one-to-one chats only, because group chats
 * contain people who never contacted the business.
 */
function defaultFilter(message, { forwardGroups = false } = {}) {
  if (SYSTEM_TYPES.has(message.type)) return false;
  const from = message.from || '';
  if (from.endsWith('@g.us')) return forwardGroups;
  return from.endsWith('@c.us') || from.endsWith('@lid');
}

module.exports = { defaultFilter };
