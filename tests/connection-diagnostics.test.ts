import { describe, it, expect, afterEach } from 'vitest';
import {
  connectTimeoutMs,
  connectionHint,
  explainConnectionError,
  withTimeout,
  ConnectionTimeoutError,
  type ConnectionTarget,
} from '../src/utils/connection-diagnostics.js';

const imap: ConnectionTarget = { protocol: 'IMAP', host: 'mail.example.com', port: 143, mode: 'starttls' };
const err = (message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), extra);

describe('connectTimeoutMs', () => {
  const saved = process.env.IMAP_MCP_CONNECT_TIMEOUT_MS;
  afterEach(() => {
    if (saved === undefined) delete process.env.IMAP_MCP_CONNECT_TIMEOUT_MS;
    else process.env.IMAP_MCP_CONNECT_TIMEOUT_MS = saved;
  });
  it('defaults to 20s, well inside an MCP request timeout', () => {
    delete process.env.IMAP_MCP_CONNECT_TIMEOUT_MS;
    expect(connectTimeoutMs()).toBe(20_000);
  });
  it('honours a valid override and ignores junk', () => {
    process.env.IMAP_MCP_CONNECT_TIMEOUT_MS = '5000';
    expect(connectTimeoutMs()).toBe(5000);
    process.env.IMAP_MCP_CONNECT_TIMEOUT_MS = 'abc';
    expect(connectTimeoutMs()).toBe(20_000);
  });
});

describe('withTimeout', () => {
  it('rejects with ConnectionTimeoutError and runs the teardown when the promise stalls', async () => {
    let tornDown = false;
    const never = new Promise<void>(() => {});
    await expect(withTimeout(never, 20, 'IMAP connect', () => { tornDown = true; })).rejects.toBeInstanceOf(ConnectionTimeoutError);
    expect(tornDown).toBe(true);
  });
  it('passes through a result that arrives in time', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, 'x')).resolves.toBe(42);
  });
});

describe('connectionHint', () => {
  it('names the certificate names on a STARTTLS host mismatch', () => {
    const e = err("Hostname/IP does not match certificate's altnames", {
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
      cert: { subjectaltname: 'DNS:mail2.example.net' },
    });
    const hint = connectionHint(e, imap)!;
    expect(hint).toContain('name mismatch');
    expect(hint).toContain('DNS:mail2.example.net');
    expect(hint).toContain('mail.example.com');
  });
  it('finds a TLS error wrapped by imapflow (_err / cause)', () => {
    const inner = err('self-signed certificate', { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    expect(connectionHint(err('Upgrade failed', { _err: inner }), imap)).toContain('not trusted');
    expect(connectionHint(err('wrapped', { cause: inner }), imap)).toContain('not trusted');
  });
  it('explains STARTTLS upgrade and connect timeouts', () => {
    expect(connectionHint(err('Failed to upgrade connection in required time', { code: 'UPGRADE_TIMEOUT' }), imap)).toContain('STARTTLS');
    expect(connectionHint(new ConnectionTimeoutError('IMAP connect did not complete within 20s'), imap)).toContain('Timed out');
  });
  it('explains refused, DNS, reset, and login failures', () => {
    expect(connectionHint(err('x', { code: 'ECONNREFUSED' }), imap)).toContain('refused');
    expect(connectionHint(err('x', { code: 'ENOTFOUND' }), imap)).toContain('could not be found');
    expect(connectionHint(err('x', { code: 'ECONNRESET' }), imap)).toContain('993 = ssl');
    expect(connectionHint(err('Command failed', { authenticationFailed: true }), imap)).toContain('rejected');
  });
  it('returns undefined for an unrecognised error', () => {
    expect(connectionHint(err('something odd'), imap)).toBeUndefined();
  });
});

describe('explainConnectionError', () => {
  it('keeps the original message and appends the hint', () => {
    const out = explainConnectionError(err('connect ECONNREFUSED 1.2.3.4:143', { code: 'ECONNREFUSED' }), imap);
    expect(out.startsWith('connect ECONNREFUSED 1.2.3.4:143\n\nHint: ')).toBe(true);
  });
  it('never includes credentials from the target or error', () => {
    const out = explainConnectionError(err('bad', { code: 'EAUTH' }), imap);
    expect(out).not.toMatch(/password=/i);
  });
});

describe('connectionHint with nodemailer errors', () => {
  it('reads the system code from an ESOCKET message', () => {
    const smtp: ConnectionTarget = { protocol: 'SMTP', host: 'mail.example.com', port: 465, mode: 'ssl' };
    expect(connectionHint(err('connect ECONNREFUSED 1.2.3.4:465', { code: 'ESOCKET' }), smtp)).toContain('refused');
  });
});
