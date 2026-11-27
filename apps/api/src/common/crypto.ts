import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config';

const key = () => Buffer.from(config.credentialsKey.padEnd(64, '0').slice(0, 64), 'hex');

/** AES-256-GCM. Output: base64(iv[12] | tag[16] | ciphertext). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

export function decrypt(payload: string): string {
  const buf = Buffer.from(payload, 'base64');
  const d = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** Remove anything that looks like a secret before text reaches logs, errors or API responses. */
export function redact(text: string, secrets: (string | undefined | null)[] = []): string {
  let out = String(text ?? '');
  for (const s of secrets) if (s && s.length > 6) out = out.split(s).join('***');
  return out
    .replace(/(xi-api-key|authorization|x-goog-api-key|api[_-]?key|key)(["'\s:=]+)[A-Za-z0-9_\-\.]{12,}/gi, '$1$2***')
    .replace(/\bsk_[A-Za-z0-9]{16,}\b/g, 'sk_***')
    .replace(/\bAIza[0-9A-Za-z_\-]{20,}\b/g, 'AIza***')
    .replace(/\bgsk_[A-Za-z0-9]{16,}\b/g, 'gsk_***');
}
