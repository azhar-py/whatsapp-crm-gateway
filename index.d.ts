/// <reference types="node" />
import { EventEmitter } from 'node:events';
import { RequestListener } from 'node:http';

export type SessionStatus = 'stopped' | 'connecting' | 'awaiting_scan' | 'ready';

export interface GatewayOptions {
  dataPath?: string;
  sessionId?: string;
  chromePath?: string;
  noSandbox?: boolean;
  forwardGroups?: boolean;
  retryBaseMs?: number;
  /** Return true to forward an inbound whatsapp-web.js message. Replaces the default filter. */
  filter?: (message: any) => boolean | Promise<boolean>;
  /** Supply your own whatsapp-web.js Client. */
  clientFactory?: (options: GatewayOptions) => any;
}

export interface ReceivedMessage {
  messageId: string;
  from: string;
  to: string;
  author: string | null;
  /** E.164 number, or null when WhatsApp hides it. */
  phone: string | null;
  name: string | null;
  isGroup: boolean;
  type: string;
  body: string;
  hasMedia: boolean;
  /** Unix seconds. */
  sentAt: number;
}

export interface MessageAck {
  messageId: string;
  to: string;
  status: 'error' | 'pending' | 'sent' | 'delivered' | 'read' | 'played' | 'unknown';
}

interface Envelope<E extends string, D> {
  id: string;
  event: E;
  timestamp: string;
  data: D;
}

export type GatewayEvent =
  | Envelope<'message.received', ReceivedMessage>
  | Envelope<'message.ack', MessageAck>
  | Envelope<'session.ready', {}>
  | Envelope<'session.disconnected', { reason: string }>;

export interface Media {
  /** Base64, without a data: prefix. */
  data: string;
  mimetype: string;
  filename?: string | null;
}

export interface SentMessage {
  id: string | null;
  to: string;
  timestamp: number | null;
}

export class WhatsAppGateway extends EventEmitter {
  constructor(options?: GatewayOptions);
  readonly status: SessionStatus;
  readonly qr: string | null;
  /** The underlying whatsapp-web.js client, or null while disconnected. */
  readonly client: any;
  start(): Promise<void>;
  stop(): Promise<void>;
  logout(): Promise<void>;
  sendText(to: string | number, text: string): Promise<SentMessage>;
  sendMedia(to: string | number, media: Media & { caption?: string }): Promise<SentMessage>;
  getMedia(messageId: string): Promise<Media>;
  on(event: 'event', listener: (event: GatewayEvent) => void): this;
  on(event: 'qr', listener: (qr: string) => void): this;
  on(event: 'warning', listener: (error: Error) => void): this;
}

export interface WebhookOptions {
  url: string;
  secret: string;
  maxAttempts?: number;
  retryBaseMs?: number;
  timeoutMs?: number;
  maxPending?: number;
}

export class WebhookDispatcher extends EventEmitter {
  constructor(options: WebhookOptions);
  deliver(event: GatewayEvent): Promise<boolean>;
  on(event: 'failed', listener: (event: GatewayEvent, error: Error) => void): this;
}

export class GatewayError extends Error {
  constructor(status: number, code: string, message: string);
  status: number;
  code: string;
}

/** Returns an Express app, usable with http.createServer or as Express middleware. */
export function createApp(options: { gateway: WhatsAppGateway; apiKey: string; bodyLimit?: string }): RequestListener & {
  listen(port: number, callback?: (error?: Error) => void): import('node:http').Server;
};
export function signPayload(secret: string, timestamp: string, body: string | Buffer): string;
export function verifyWebhook(options: {
  secret: string;
  timestamp?: string;
  signature?: string;
  body: string | Buffer;
  toleranceSeconds?: number;
}): boolean;
