import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

export const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
/** Signature for messages from other companies. */
export const sign = (raw: string | Buffer) => createHmac('sha256', config.WEBHOOK_SECRET).update(raw).digest('hex');
export function signatureOk(raw: string | Buffer, given: string) {
  const [a, b] = [Buffer.from(given), Buffer.from(sign(raw))];
  return a.length === b.length && timingSafeEqual(a, b);
}
