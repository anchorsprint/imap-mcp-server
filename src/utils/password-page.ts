/**
 * A one-off page on 127.0.0.1 where the user types their mailbox password, so
 * it goes straight into the system password store and never through the chat,
 * the extension's settings or an environment variable.
 *
 * The page lives at an unguessable path, closes after a successful save or
 * after 10 minutes, and only accepts input: nothing can be read back from it.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isLoginRejected, logStep, serverReply } from './connection-diagnostics.js';
import { describePassword } from './password-variants.js';

const LIFETIME_MS = 10 * 60_000;
const MAX_BODY_BYTES = 8 * 1024;

export interface PasswordPageOptions {
  /** One page is open per key at a time. */
  key: string;
  title: string;
  user: string;
  storeLabel: string;
  /** Checks and saves the password; throws if it does not work. */
  submit: (password: string) => Promise<void>;
}

const pages = new Map<string, Promise<string>>();

/** Opens the page (or reuses the open one) and returns its address. */
export function openPasswordPage(options: PasswordPageOptions): Promise<string> {
  let page = pages.get(options.key);
  if (!page) {
    page = startPage(options);
    pages.set(options.key, page);
    page.catch(() => pages.delete(options.key));
  }
  return page;
}

async function startPage(options: PasswordPageOptions): Promise<string> {
  const path = `/${randomBytes(24).toString('hex')}`;
  let origin = '';
  let busy = false;

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      logStep('IMAP', `password page error: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) send(res, 500, options, { error: 'Something went wrong. Please try again.' });
    });
  });

  const close = () => {
    clearTimeout(expiry);
    pages.delete(options.key);
    server.close();
  };
  const expiry = setTimeout(close, LIFETIME_MS);
  expiry.unref();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // The Host check stops DNS rebinding, the Origin check stops other sites posting here.
    if (`http://${req.headers.host}` !== origin || req.url !== path) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'GET') return send(res, 200, options);
    if (req.method !== 'POST' || (req.headers.origin && req.headers.origin !== origin)) {
      res.writeHead(403).end();
      return;
    }
    const body = await readBody(req);
    if (body === undefined) {
      res.writeHead(413, { Connection: 'close' }).end();
      return;
    }
    let password = new URLSearchParams(body).get('password') ?? '';
    // Google shows app passwords as "abcd efgh ijkl mnop"; drop the display spaces.
    if (/^\s*[a-z]{4}( [a-z]{4}){3}\s*$/i.test(password)) password = password.replace(/\s+/g, '');
    if (!password) return send(res, 400, options, { error: 'Please type your password.' });
    if (busy) return send(res, 409, options, { error: 'Still checking the last password. Please wait a moment.' });

    busy = true;
    try {
      await submitPassword(password);
    } catch (err) {
      let message = err instanceof Error ? err.message : String(err);
      if (isLoginRejected(err)) {
        const reply = serverReply(err);
        message = `The mail server did not accept this password.${reply ? ` It replied: "${reply}".` : ''}\n\n` +
          `${describeTyped(password)} If that is not what you expect, tick "Show password" and type it by hand. ` +
          'Some providers need an app password.';
      }
      return send(res, 400, options, { error: message });
    } finally {
      busy = false;
    }
    res.once('finish', close);
    send(res, 200, options, { done: true });
  }

  /** Tries the password as typed, then without stray spaces around it (easily copied along). */
  async function submitPassword(password: string): Promise<void> {
    const trimmed = password.trim();
    try {
      await options.submit(password);
    } catch (err) {
      if (!isLoginRejected(err)) throw err;
      logStep('IMAP', `password page: server rejected the login (${describePassword(password)}); server reply: ${serverReply(err) ?? 'none'}`);
      if (!trimmed || trimmed === password) throw err;
      logStep('IMAP', 'password page: trying again without the spaces around the password');
      await options.submit(trimmed);
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = origin + path;
  logStep('IMAP', 'password page opened');
  openInBrowser(url);
  return url;
}

function readBody(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => resolve(size > MAX_BODY_BYTES ? undefined : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Best effort: the address is also in the error the user sees. */
function openInBrowser(url: string): void {
  if (process.env.IMAP_MCP_OPEN_BROWSER === '0') return;
  let command = 'xdg-open';
  let args = [url];
  if (process.platform === 'win32') {
    command = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\rundll32.exe`;
    args = ['url.dll,FileProtocolHandler', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
  }
  // The launcher points HOME/USERPROFILE at an isolated folder; a browser
  // started with those would open an empty profile.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (env.IMAP_MCP_REAL_HOME) {
    env.HOME = env.IMAP_MCP_REAL_HOME;
    env.USERPROFILE = env.IMAP_MCP_REAL_HOME;
  }
  try {
    const child = spawn(command, args, { env, stdio: 'ignore', detached: true });
    child.on('error', (err) => logStep('IMAP', `could not open the browser: ${err.message}`));
    child.unref();
  } catch (err) {
    logStep('IMAP', `could not open the browser: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Lets the user spot an autofilled or altered password without showing it. */
function describeTyped(password: string): string {
  const dollars = password.split('$').length - 1;
  const signs = dollars ? `, including ${dollars} "$"` : '';
  return `The password sent had ${password.length} characters${signs}.`;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function send(
  res: ServerResponse,
  status: number,
  options: PasswordPageOptions,
  state: { error?: string; done?: boolean } = {},
): void {
  const nonce = randomBytes(16).toString('base64');
  const title = escapeHtml(options.title);
  const where = escapeHtml(options.storeLabel);
  const content = state.done
    ? `<h1>Password saved</h1>
<p>It is stored in ${where} on this computer. You can close this page, go back to Claude and ask again.</p>`
    : `<h1>${title}</h1>
<p>Type the email password for <strong>${escapeHtml(options.user)}</strong>.</p>
${state.error ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>` : ''}
<form method="post">
<label for="password">Email password</label>
<input id="password" name="password" type="password" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore data-form-type="other" autofocus required>
<label class="show"><input id="show" type="checkbox"> Show password</label>
<button>Check and save</button>
</form>
<p class="note">Saved in ${where} on this computer. Claude does not see it.</p>
<script nonce="${nonce}">
document.getElementById('show').addEventListener('change', (e) => {
  document.getElementById('password').type = e.target.checked ? 'text' : 'password';
});
</script>`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    Connection: 'close',
  });
  res.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>
:root{color-scheme:light dark}
body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:12vh auto;padding:0 1.25rem}
h1{font-size:1.4rem}
label{display:block;font-weight:600;margin-top:1.25rem}
input,button{font:inherit;width:100%;box-sizing:border-box;padding:.6rem .75rem;margin-top:.4rem;border-radius:.4rem;border:1px solid #888}
button{margin-top:1rem;border:0;background:#1f5fbf;color:#fff;font-weight:600;cursor:pointer}
.show{font-weight:400;margin-top:.6rem}
.show input{width:auto;margin:0 .4rem 0 0}
.error{background:#b3261e;color:#fff;padding:.6rem .75rem;border-radius:.4rem;white-space:pre-line}
.note{font-size:.875rem;opacity:.75}
</style></head><body>${content}</body></html>`);
}
