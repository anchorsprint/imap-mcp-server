import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const attempts: string[] = [];
let accepted = '';
let failure: () => Error = () => Object.assign(new Error('Command failed'), { authenticationFailed: true, responseText: 'LOGIN rejected' });
vi.mock('imapflow', () => ({
  ImapFlow: class {
    usable = true;
    constructor(private o: any) {}
    connect() {
      attempts.push(this.o.auth.pass);
      return this.o.auth.pass === accepted ? Promise.resolve() : Promise.reject(failure());
    }
    logout() { return Promise.resolve(); }
    close() {}
    on() {}
  },
}));

import { ImapService } from '../src/services/imap-service.js';
import { describePassword, forgetVariant, passwordVariants } from '../src/utils/password-variants.js';

const account = (password: string) => ({ id: 'a', name: 'A', host: 'h', port: 993, tls: true, user: 'u', password }) as any;
// What Claude Desktop does to a typed value.
const throughDesktop = (typed: string) => '${user_config.password}'.replace(/\$\{user_config.password\}/g, typed);

describe('dollar signs lost in the settings form', () => {
  const rejected = failure;
  beforeEach(() => { attempts.length = 0; failure = rejected; process.env.IMAP_MCP_RESTORE_DOLLARS = '1'; forgetVariant('a'); });
  afterEach(() => { delete process.env.IMAP_MCP_RESTORE_DOLLARS; });

  it('logs in with a "$$" password that arrived as "$", and remembers it', async () => {
    accepted = 'ab$$cd';
    const received = throughDesktop('ab$$cd');
    expect(received).toBe('ab$cd');
    const svc = new ImapService();
    await svc.connect(account(received));
    expect(attempts).toEqual(['ab$cd', 'ab$$cd']);
    await svc.disconnect('a');
    await svc.connect(account(received));
    expect(attempts).toEqual(['ab$cd', 'ab$$cd', 'ab$$cd']);
  });

  it('tries a single "$" password unchanged first', async () => {
    accepted = 'ab$cd';
    await new ImapService().connect(account(throughDesktop('ab$cd')));
    expect(attempts).toEqual(['ab$cd']);
  });

  it('tries only once without "$", and reports the server reply', async () => {
    accepted = 'other';
    await expect(new ImapService().connect(account('plain'))).rejects.toThrow(/Server reply: LOGIN rejected/);
    expect(attempts).toEqual(['plain']);
  });

  it('does not retry on a network failure', async () => {
    failure = () => Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    await expect(new ImapService().connect(account('ab$cd'))).rejects.toThrow(/refused/);
    expect(attempts).toHaveLength(1);
  });

  it('is off unless the launcher enables it, and never prints the password', () => {
    delete process.env.IMAP_MCP_RESTORE_DOLLARS;
    expect(passwordVariants('a', 'x$y')).toHaveLength(1);
    expect(describePassword('se$cret')).toBe('password: 7 characters, 1 dollar sign(s), "$$" absent');
  });
});
