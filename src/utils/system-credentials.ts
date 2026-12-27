/**
 * Reads the mailbox password from the operating system's password store
 * (Windows Credential Manager, macOS Keychain) instead of the environment.
 *
 * Enabled by the Claude Desktop launcher with IMAP_MCP_CREDENTIAL_STORE=system.
 * It applies to accounts with no password of their own. The password is read
 * at each login and never copied to process.env, a file or a log. When none is
 * saved, or the server rejects it, the user is sent to a local page to type it
 * (see password-page.ts); it never passes through the chat.
 */
import type { ImapAccount } from '../types/index.js';
import { isLoginRejected, logStep, serverReply } from './connection-diagnostics.js';
import { openPasswordPage } from './password-page.js';

export interface PasswordStore {
  get(user: string): string | null;
  set(user: string, password: string): void;
}

export function systemStoreEnabled(): boolean {
  return process.env.IMAP_MCP_CREDENTIAL_STORE === 'system';
}

/** Name the saved password is filed under, e.g. "Acme Email". */
export function credentialService(): string {
  return process.env.IMAP_MCP_CREDENTIAL_SERVICE || 'imap-mcp-server';
}

export function storeLabel(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'Windows Credential Manager';
  if (platform === 'darwin') return 'macOS Keychain';
  return "this computer's password store";
}

/**
 * macOS finds the login keychain through $HOME, which the launcher points at
 * an isolated folder. Put the real one back for the duration of the call.
 */
function withRealHome<T>(fn: () => T): T {
  const real = process.env.IMAP_MCP_REAL_HOME;
  if (process.platform !== 'darwin' || !real) return fn();
  const isolated = process.env.HOME;
  process.env.HOME = real;
  try {
    return fn();
  } finally {
    if (isolated === undefined) delete process.env.HOME;
    else process.env.HOME = isolated;
  }
}

let store: PasswordStore | undefined;

/** Replaces the store. For tests. */
export function setPasswordStore(replacement: PasswordStore | undefined): void {
  store = replacement;
}

async function passwordStore(): Promise<PasswordStore> {
  if (store) return store;
  try {
    const mod = await import('@napi-rs/keyring');
    const Entry = mod.Entry ?? (mod as unknown as { default: typeof mod }).default.Entry;
    const entry = (user: string) => new Entry(credentialService(), user);
    store = {
      get: (user) => withRealHome(() => entry(user).getPassword()),
      set: (user, password) => withRealHome(() => entry(user).setPassword(password)),
    };
    return store;
  } catch (err) {
    throw new Error(`Could not open ${storeLabel()}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Runs `login` with the saved password. If there is none, or the server
 * rejects it, opens the password page and throws an error that says where it
 * is. The page tries a new password with the same `login` before saving it.
 */
export async function loginWithSystemPassword(
  account: ImapAccount,
  login: (password: string) => Promise<void>,
): Promise<void> {
  const passwords = await passwordStore();
  const saved = passwords.get(account.user);
  let reason = `No password is saved for ${account.user} yet.`;
  if (saved) {
    try {
      await login(saved);
      return;
    } catch (err) {
      if (!isLoginRejected(err)) throw err;
      const reply = serverReply(err);
      logStep('IMAP', `account ${account.id}: server rejected the password saved in ${storeLabel()}; server reply: ${reply ?? 'none'}`);
      const detail = reply ? ` (server reply: ${reply})` : '';
      reason = `The mail server rejected the saved password for ${account.user}${detail}.`;
    }
  }

  const url = await openPasswordPage({
    key: account.id,
    title: credentialService(),
    user: account.user,
    storeLabel: storeLabel(),
    submit: async (password) => {
      await login(password);
      passwords.set(account.user, password);
      logStep('IMAP', `account ${account.id}: password saved in ${storeLabel()}`);
    },
  });
  throw new Error(
    `${reason} A page to enter it should have opened in the user's browser. If not, ask them to open ${url} ` +
    `on this computer, type the password there, then try again. ` +
    `Do not ask for the password in this chat: it is saved in ${storeLabel()} and Claude never sees it.`
  );
}
