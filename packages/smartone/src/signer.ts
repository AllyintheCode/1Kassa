import { createHash } from 'node:crypto';

/**
 * SmartOne Cashbox Fiscal API v4.1 — request signing.
 *
 * Verified against the complete example in PDF §4 (docs/phase-1/05-fiscal-integration.md §3):
 *   dataB64 = base64(UTF-8 JSON)
 *   sign    = base64( lowercase_hex( SHA1( dataB64 + merchantId ) ) )
 * Base64 is applied to the hex digest TEXT, not to the raw 20 digest bytes.
 */
export function encodeData(json: string): string {
  return Buffer.from(json, 'utf8').toString('base64');
}

export function signData(dataB64: string, merchantId: string): string {
  if (!merchantId) throw new Error('merchantId is required');
  const hex = createHash('sha1').update(dataB64 + merchantId, 'utf8').digest('hex');
  return Buffer.from(hex, 'ascii').toString('base64');
}

/**
 * How the Base64 values are URL-encoded in the POST body.
 * - EQUALS_ONLY: exactly what the PDF example shows ('=' -> %3D; '+' and '/' left as-is).
 * - FULL: RFC 3986 percent-encoding ('+' -> %2B, '/' -> %2F, '=' -> %3D).
 * ⚠ Open question Q-AZS-1 — to be decided by a test against the SmartOne test environment.
 */
export type UrlEncodingStrategy = 'EQUALS_ONLY' | 'FULL';

export function urlEncodeB64(value: string, strategy: UrlEncodingStrategy): string {
  return strategy === 'FULL' ? encodeURIComponent(value) : value.replace(/=/g, '%3D');
}

export interface SignedRequest {
  /** Exact JSON text that was signed (keep for audit; never re-serialise). */
  json: string;
  dataB64: string;
  signB64: string;
  /** Body for HTTP POST: data=...&sign=... */
  body: string;
}

export function buildSignedRequest(
  payload: unknown,
  merchantId: string,
  strategy: UrlEncodingStrategy = 'EQUALS_ONLY',
): SignedRequest {
  const json = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const dataB64 = encodeData(json);
  const signB64 = signData(dataB64, merchantId);
  return {
    json,
    dataB64,
    signB64,
    body: `data=${urlEncodeB64(dataB64, strategy)}&sign=${urlEncodeB64(signB64, strategy)}`,
  };
}
