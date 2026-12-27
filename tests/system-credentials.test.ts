import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request } from 'node:http';
import type { ImapAccount } from '../src/types/index.js';
import { loginWithSystemPassword, setPasswordStore } from '../src/utils/system-credentials.js';
import { ImapService } from '../src/services/imap-service.js';
import { SmtpService } from '../src/services/smtp-service.js';

const rejected = () => Object.assign(new Error('auth failed'), { authenticationFailed: true, responseText: 'Invalid login' });

let saved: Map<string, string>;
let nextId = 0;
let account: ImapAccount;

beforeEach(() => {
  vi.stubEnv('IMAP_MCP_CREDENTIAL_STORE', 'system');
  vi.stubEnv('IMAP_MCP_CREDENTIAL_SERVICE', 'Acme <Email>');
  vi.stubEnv('IMAP_MCP_OPEN_BROWSER', '0');
  saved = new Map();
  setPasswordStore({ get: (u) => saved.get(u) ?? null, set: (u, p) => { saved.set(u, p); } });
  account = {
    id: `a${nextId++}`, name: 'Mailbox', host: 'mail.example.com', port: 993, tls: true,
    user: 'user@example.com', password: '', email: 'user@example.com',
    smtp: { host: 'mail.example.com', port: 465, secure: true, user: 'user@example.com', password: '' },
  } as ImapAccount;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setPasswordStore(undefined);
});

async function pageUrl(login: (p: string) => Promise<void>): Promise<string> {
  const err = await loginWithSystemPassword(account, login).then(() => undefined, (e: Error) => e);
  const url = err?.message.match(/http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}/)?.[0];
  if (!url) throw new Error(`no page address in: ${err?.message}`);
  return url;
}
const post = (url: string, password: string, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', body: new URLSearchParams({ password }), headers });

describe('password from the system store', () => {
  it('logs in with the saved password exactly as stored', async () => {
    saved.set('user@example.com', 'pa$$w0rd $&');
    const login = vi.fn(async () => {});
    await loginWithSystemPassword(account, login);
    expect(login.mock.calls).toEqual([['pa$$w0rd $&']]);
  });

  it('asks on a local page when nothing is saved, then checks and saves', async () => {
    const login = vi.fn(async () => {});
    const url = await pageUrl(login);
    expect(login).not.toHaveBeenCalled();

    const html = await (await fetch(url)).text();
    expect(html).toContain('user@example.com');
    expect(html).toContain('Acme &lt;Email&gt;');

    const res = await post(url, 'pa$$ w0rd&+');
    expect(await res.text()).toContain('Password saved');
    expect(login.mock.calls).toEqual([['pa$$ w0rd&+']]);
    expect(saved.get('user@example.com')).toBe('pa$$ w0rd&+');
    expect(JSON.stringify(process.env)).not.toContain('pa$$ w0rd&+');
    await expect(fetch(url)).rejects.toThrow(); // closed after saving
  });

  it('does not save a password the server rejects, and keeps the page open', async () => {
    const login = vi.fn(async (p: string) => { if (p !== 'right') throw rejected(); });
    const url = await pageUrl(login);
    const bad = await post(url, 'wrong');
    expect(bad.status).toBe(400);
    const page = await bad.text();
    expect(page).toContain('did not accept this password');
    expect(page).toContain('Invalid login');
    expect(page).toContain('had 5 characters');
    expect(page).not.toContain('wrong');
    expect(saved.size).toBe(0);
    expect((await post(url, 'right')).status).toBe(200);
    expect(saved.get('user@example.com')).toBe('right');
  });

  it('tries again without spaces copied along, and saves what worked', async () => {
    const login = vi.fn(async (p: string) => { if (p !== 'pa$$') throw rejected(); });
    const url = await pageUrl(login);
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect((await post(url, ' pa$$\n')).status).toBe(200);
    expect(saved.get('user@example.com')).toBe('pa$$');
    const log = err.mock.calls.join('');
    expect(log).toContain('2 dollar sign(s)');
    expect(log).toContain('Invalid login');
    expect(log).not.toContain('pa$$');
  });

  it('asks again when the saved password is rejected, and reuses the open page', async () => {
    saved.set('user@example.com', 'old');
    const login = async (p: string) => { if (p === 'old') throw rejected(); };
    await expect(loginWithSystemPassword(account, login)).rejects.toThrow(/rejected the saved password.*Invalid login/);
    const url = await pageUrl(login);
    expect(await pageUrl(login)).toBe(url);
    await post(url, 'new');
    expect(saved.get('user@example.com')).toBe('new');
  });

  it('passes on network errors without asking for a password', async () => {
    saved.set('user@example.com', 'pw');
    await expect(loginWithSystemPassword(account, async () => { throw new Error('ECONNREFUSED'); })).rejects.toThrow(/^ECONNREFUSED$/);
  });

  it('removes the display spaces from a Google app password', async () => {
    const url = await pageUrl(async () => {});
    await post(url, 'abcd efgh ijkl mnop');
    expect(saved.get('user@example.com')).toBe('abcdefghijklmnop');
  });

  it('refuses other paths, hosts, origins and oversized input', async () => {
    const login = vi.fn(async () => {});
    const url = await pageUrl(login);
    const u = new URL(url);
    expect((await fetch(`${u.origin}/`)).status).toBe(404);
    const rebound = await new Promise<number>((resolve, reject) => {
      request({ host: u.hostname, port: u.port, path: u.pathname, headers: { Host: 'evil.example' } },
        (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject).end();
    });
    expect(rebound).toBe(404);
    expect((await post(url, 'x', { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(url, 'x'.repeat(10_000))).status).toBe(413);
    expect(login).not.toHaveBeenCalled();
    await post(url, 'ok');
  });
});

describe('services use the system store for accounts without a password', () => {
  it('IMAP', async () => {
    saved.set('user@example.com', 'pw');
    const service = new ImapService();
    const connectOnce = vi.spyOn(service as any, 'connectOnce').mockResolvedValue(undefined);
    await service.connect(account);
    expect(connectOnce).toHaveBeenCalledWith(account, 'pw');
    expect(account.password).toBe('');
  });

  it('SMTP', async () => {
    saved.set('user@example.com', 'pw');
    const service = new SmtpService();
    const transporter = {} as any;
    const open = vi.spyOn(service as any, 'openTransporter').mockResolvedValue(transporter);
    expect(await service.createTransporter(account)).toBe(transporter);
    expect(open).toHaveBeenCalledWith(account, account.smtp, 'pw');
  });

  it('leaves accounts with their own password alone', async () => {
    const service = new ImapService();
    const connectOnce = vi.spyOn(service as any, 'connectOnce').mockResolvedValue(undefined);
    await service.connect({ ...account, password: 'own' });
    expect(connectOnce).toHaveBeenCalledWith(expect.anything(), 'own');
  });
});
