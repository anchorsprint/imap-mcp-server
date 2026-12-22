/**
 * Connection diagnostics shared by ImapService and SmtpService:
 *  - one hard timeout for "connect + TLS/STARTTLS + login" (and SMTP verify),
 *    so a stalled server turns into a clear tool error instead of a request
 *    that outlives the MCP client's own timeout;
 *  - step logs on stderr (identifiers only: host, port, mode, timings, error
 *    codes; never credentials), so a host's MCP log shows how far a
 *    connection got;
 *  - plain-language error messages for the common failures (TLS certificate
 *    name mismatch, untrusted certificate, timeout, refused, DNS, login).
 */

import { appendLogFile } from './password-variants.js';

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;

/** Timeout for one connection attempt. Override with IMAP_MCP_CONNECT_TIMEOUT_MS. */
export function connectTimeoutMs(): number {
  const raw = Number(process.env.IMAP_MCP_CONNECT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CONNECT_TIMEOUT_MS;
}

/** Step logs are on by default; IMAP_MCP_LOG_CONNECT=0 turns them off. */
function stepLogsEnabled(): boolean {
  const v = (process.env.IMAP_MCP_LOG_CONNECT ?? '').toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off');
}

/** Writes one connection step to stderr (never stdout, which carries MCP JSON-RPC). */
export function logStep(scope: 'IMAP' | 'SMTP', message: string): void {
  if (!stepLogsEnabled()) return;
  const line = `[${new Date().toISOString()}] [${scope}] ${message}\n`;
  process.stderr.write(line);
  appendLogFile(line);
}

/**
 * Minimal imapflow logger: forwards imapflow's info/warn/error milestones
 * ("Established TLS session", "User authenticated", server alerts) to the step
 * log. Debug output (raw protocol lines) is dropped. Only whitelisted fields
 * are printed.
 */
export function imapStepLogger(label: string) {
  const forward = (level: string) => (entry: Record<string, unknown> | undefined) => {
    if (!entry || typeof entry !== 'object') return;
    const msg = typeof entry.msg === 'string' ? entry.msg : undefined;
    const err = entry.err as { message?: string; code?: string } | undefined;
    if (!msg && !err) return;
    const extra = [
      err?.code ? `code=${err.code}` : '',
      err?.message ? `error=${err.message}` : '',
      typeof entry.alert === 'string' ? `alert=${entry.alert}` : '',
    ].filter(Boolean).join(' ');
    logStep('IMAP', `${label} ${level}: ${msg ?? 'error'}${extra ? ` (${extra})` : ''}`);
  };
  const noop = () => {};
  return { debug: noop, info: forward('info'), warn: forward('warn'), error: forward('error') };
}

export class ConnectionTimeoutError extends Error {
  readonly code = 'CONNECT_TIMEOUT';
  constructor(message: string) {
    super(message);
    this.name = 'ConnectionTimeoutError';
  }
}

/**
 * Races `promise` against a timer. On timeout, `onTimeout` runs (to tear down
 * the socket) and the returned promise rejects with ConnectionTimeoutError.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string, onTimeout?: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try { onTimeout?.(); } catch { /* best effort */ }
      reject(new ConnectionTimeoutError(`${what} did not complete within ${Math.round(ms / 1000)}s`));
    }, ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface ErrorLike {
  message?: string;
  code?: string;
  host?: string;
  reason?: string;
  authenticationFailed?: boolean;
  responseCode?: number;
  responseText?: string;
  response?: unknown;
  cert?: { subjectaltname?: string; subject?: { CN?: string } };
  cause?: unknown;
  _err?: unknown;
}

/** Walks err.cause / err._err (imapflow wraps the original socket error). */
function errorChain(err: unknown): ErrorLike[] {
  const chain: ErrorLike[] = [];
  let cur: unknown = err;
  while (cur && typeof cur === 'object' && chain.length < 5) {
    chain.push(cur as ErrorLike);
    const e = cur as ErrorLike;
    cur = e.cause ?? e._err;
  }
  return chain;
}

const UNTRUSTED_CERT_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
  'CERT_UNTRUSTED',
]);

export interface ConnectionTarget {
  protocol: 'IMAP' | 'SMTP';
  host: string;
  port: number;
  /** 'ssl' (implicit TLS), 'starttls', or 'plain'. */
  mode: string;
}

export function describeTarget(t: ConnectionTarget): string {
  return `${t.protocol} ${t.host}:${t.port} (${t.mode})`;
}

/** True when the server answered and refused the login (not a network or TLS failure). */
export function isLoginRejected(err: unknown): boolean {
  return errorChain(err).some(e => e.authenticationFailed === true || e.code === 'EAUTH' || e.responseCode === 535);
}

/** The server's own words when it refused something, for logs and errors. */
export function serverReply(err: unknown): string | undefined {
  for (const e of errorChain(err)) {
    if (e.responseText) return e.responseText;
    if (typeof e.response === 'string' && e.response) return e.response;
  }
  return undefined;
}

/** The code of the first error in the chain that has one, for log lines. */
export function errorCode(err: unknown): string | undefined {
  return errorChain(err).find(e => e.code)?.code;
}

/**
 * Returns a hint explaining a connection failure in plain words, or undefined
 * when the error is not one we recognise. The original message is kept by the
 * caller; this only adds the "what to do" part.
 */
export function connectionHint(err: unknown, t: ConnectionTarget): string | undefined {
  const chain = errorChain(err);
  const codes = new Set(chain.map(e => e.code).filter(Boolean) as string[]);
  const messages = chain.map(e => e.message ?? '').join(' | ');
  // nodemailer reports socket failures as code ESOCKET with the system code
  // only in the message ("connect ECONNREFUSED 1.2.3.4:465").
  for (const m of messages.matchAll(/\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EPIPE)\b/g)) codes.add(m[1]);
  const where = describeTarget(t);

  const altName = chain.find(e => e.code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /altnames|does not match certificate/i.test(e.message ?? ''));
  if (altName) {
    const names = altName.cert?.subjectaltname || (altName.cert?.subject?.CN ? `CN=${altName.cert.subject.CN}` : '');
    return (
      `TLS certificate name mismatch on ${where}: the server's certificate is not issued for "${t.host}"` +
      (names ? ` (it covers: ${names})` : '') +
      `. Set the server name to one the certificate covers, or ask IT to install a certificate for "${t.host}".`
    );
  }
  if ([...codes].some(c => UNTRUSTED_CERT_CODES.has(c)) || /self[- ]signed|unable to verify|issuer certificate/i.test(messages)) {
    return (
      `TLS certificate on ${where} is not trusted (self-signed or issued by a private CA). ` +
      `Ask IT to install a certificate from a public CA, or to install their CA certificate in Windows/macOS so this computer trusts it.`
    );
  }
  if (codes.has('CERT_HAS_EXPIRED') || /certificate has expired/i.test(messages)) {
    return `TLS certificate on ${where} has expired. Ask IT to renew it.`;
  }
  if (codes.has('UPGRADE_TIMEOUT') || /upgrade connection/i.test(messages)) {
    return (
      `STARTTLS on ${where} did not finish. The server or a firewall may be blocking the TLS upgrade. ` +
      `Try the SSL port instead (IMAP 993 with "ssl", SMTP 465), or ask IT whether STARTTLS is enabled.`
    );
  }
  if (codes.has('CONNECT_TIMEOUT') || codes.has('ETIMEDOUT') || codes.has('GREETING_TIMEOUT') || /timed? ?out|required time|did not complete within/i.test(messages)) {
    return (
      `Timed out talking to ${where}. Check that this computer can reach the server on port ${t.port} ` +
      `(office network or VPN), that the port matches the encryption setting, and that no firewall or antivirus is intercepting mail traffic.`
    );
  }
  if (codes.has('ECONNREFUSED')) {
    return `${where} refused the connection. The port is probably wrong or the service is not enabled for this port.`;
  }
  if (codes.has('ENOTFOUND') || codes.has('EAI_AGAIN')) {
    return `Server name "${t.host}" could not be found. Check the spelling, or connect to the office network or VPN.`;
  }
  if (codes.has('ECONNRESET') || codes.has('EPIPE')) {
    return (
      `${where} closed the connection. The encryption setting may not match the port ` +
      `(IMAP: 993 = ssl, 143 = starttls; SMTP: 465 = ssl, 587 = starttls).`
    );
  }
  if (/wrong version number|packet length too long|ssl3_get_record|unknown protocol/i.test(messages)) {
    return `Encryption setting does not match the port on ${where} (IMAP: 993 = ssl, 143 = starttls; SMTP: 465 = ssl, 587 = starttls).`;
  }
  if (chain.some(e => e.authenticationFailed) || codes.has('EAUTH') || /authenticat|invalid credentials|login failed/i.test(messages)) {
    return `Login to ${where} was rejected. Check the email address and password (some servers need an app password).`;
  }
  return undefined;
}

/** "<original message>\n\nHint: <hint>" when we have a hint, else the original message. */
export function explainConnectionError(err: unknown, t: ConnectionTarget, original?: string): string {
  const message = original ?? (err instanceof Error ? err.message : String(err));
  const hint = connectionHint(err, t);
  return hint ? `${message}\n\nHint: ${hint}` : message;
}
