import { buildSignedRequest, encodeData, signData, urlEncodeB64, SMARTONE_ENDPOINTS } from '../src';

/**
 * Golden vector: the complete signing example from SmartOne Cashbox Fiscal API v4.1, §4.
 * PDF_DATA_B64 is the PDF's data value with lines joined and %3D decoded.
 */
const PDF_DATA_B64 =
  'eyJkb2NOdW1iZXIiOiAgIjEyMyIsImVtcGxveWVlTmFtZSI6ICLQmNCy0LDQvdC+0LIiLCJhbW91bnQiOiAgMTUwMD' +
  'AsImN1cnJlbmN5IjogIkFaTiIsCiAiaXRlbXMiOiBbeyJpdGVtSWQiOiAiMTExMSIsICJpdGVtTmFtZSI6ICLQodC1' +
  '0LzQtdGH0LrQuCIsICJpdGVtUVJDb2RlIjogIiIsICJpdGVtUXR5IjogMjAwMCwKICJpdGVtQW1vdW50IjogMTUwMD' +
  'AsImRpc2NvdW50IjogMCwiaXRlbVRheGVzIjogW3sidGF4TmFtZSI6ICLQndCU0KEiLCJ0YXhQcmMiOiAxODAwfV19' +
  'XSwKICJwYXltZW50cyIgOiB7ImNhc2hBbW91bnQiOiAxNTAwMCwiY2FzaGxlc3NBbW91bnQiOiAwLCJvdGhlckFtb3' +
  'VudCI6IDB9fQ==';
const PDF_MERCHANT_ID = '9662a13f5b4f46dbb1751bbbf86ed402'; // published documentation example, not a credential
const PDF_SIGN_B64 = 'ZmNlOTU1MjlkNzI0NjYxOTE2ODNlMDJiMTdhOGIxMjA0YzE2NWE0OQ==';
const PDF_SHA1_HEX = 'fce95529d72466191683e02b17a8b1204c165a49';

describe('SmartOne v4.1 signer', () => {
  const json = Buffer.from(PDF_DATA_B64, 'base64').toString('utf8');

  it('re-encodes the PDF JSON to the identical Base64 data', () => {
    expect(encodeData(json)).toBe(PDF_DATA_B64);
  });

  it('reproduces the PDF sign value', () => {
    expect(signData(PDF_DATA_B64, PDF_MERCHANT_ID)).toBe(PDF_SIGN_B64);
    expect(Buffer.from(PDF_SIGN_B64, 'base64').toString('ascii')).toBe(PDF_SHA1_HEX);
  });

  it('builds the body exactly as in the PDF (EQUALS_ONLY strategy)', () => {
    const req = buildSignedRequest(json, PDF_MERCHANT_ID, 'EQUALS_ONLY');
    expect(req.body.endsWith('%3D%3D&sign=ZmNlOTU1MjlkNzI0NjYxOTE2ODNlMDJiMTdhOGIxMjA0YzE2NWE0OQ%3D%3D')).toBe(true);
    expect(req.body).toContain('LQmNCy0LDQvdC+0LIi'); // '+' left unencoded, as in the PDF example
  });

  it('FULL strategy percent-encodes + / =', () => {
    expect(urlEncodeB64('a+b/c=', 'FULL')).toBe('a%2Bb%2Fc%3D');
  });

  it('rejects an empty merchantId', () => {
    expect(() => signData('abc', '')).toThrow();
  });

  it('lists exactly the 19 documented endpoints', () => {
    expect(SMARTONE_ENDPOINTS).toHaveLength(19);
  });
});
