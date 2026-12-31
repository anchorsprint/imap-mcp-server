/**
 * Works around Claude Desktop changing "$" in extension settings.
 *
 * Desktop fills "${user_config.password}" with JavaScript's String.replace,
 * where "$$" in the replacement text means a single "$". A password typed with
 * "$$" therefore reaches the connector with one "$" and the server rejects it.
 * The connector cannot tell the two cases apart, so when the launcher sets
 * IMAP_MCP_RESTORE_DOLLARS=1 a rejected login is retried once with every "$"
 * doubled. The form that works is remembered for later connections.
 */
import { appendFileSync } from 'node:fs';

const working = new Map<string, 'as-received' | 'restored'>();

export interface PasswordVariant {
  kind: 'as-received' | 'restored';
  value: string;
}

export function passwordVariants(accountId: string, password: string): PasswordVariant[] {
  const received: PasswordVariant = { kind: 'as-received', value: password };
  if (process.env.IMAP_MCP_RESTORE_DOLLARS !== '1' || !password.includes('$')) return [received];
  const restored: PasswordVariant = { kind: 'restored', value: password.replaceAll('$', () => '$$') };
  const known = working.get(accountId);
  if (known) return [known === 'restored' ? restored : received];
  return [received, restored];
}

export function rememberVariant(accountId: string, kind: PasswordVariant['kind']): void {
  working.set(accountId, kind);
}

export function forgetVariant(accountId: string): void {
  working.delete(accountId);
}

/** Describes a password for logs without revealing any of its characters except "$". */
export function describePassword(password: string): string {
  if (!password) return 'password: empty';
  const dollars = password.split('$').length - 1;
  return [
    `password: ${password.length} characters`,
    `${dollars} dollar sign(s)`,
    `"$$" ${password.includes('$$') ? 'present' : 'absent'}`,
    ...(password !== password.trim() ? ['has leading or trailing space'] : []),
  ].join(', ');
}

/** Mirrors step logs into the file named by IMAP_MCP_LOG_FILE, if any. */
export function appendLogFile(line: string): void {
  const file = process.env.IMAP_MCP_LOG_FILE;
  if (!file) return;
  try { appendFileSync(file, line); } catch { /* best effort */ }
}
