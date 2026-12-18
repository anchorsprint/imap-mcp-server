import { describe, it, expect, beforeAll } from 'vitest';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The Claude Desktop launcher must answer the MCP initialize request without
// touching the mail server: Desktop gives up after ~2 minutes ("Unable to
// connect to extension server") if it doesn't. Here the mail server is an
// unroutable address, so any connect at startup would stall the handshake.
const root = path.resolve(__dirname, '..');
const hasDist = existsSync(path.join(root, 'dist', 'index.js'));

describe.skipIf(!hasDist)('installer launcher handshake', () => {
  let stage: string;
  let home: string;
  beforeAll(() => {
    stage = mkdtempSync(path.join(os.tmpdir(), 'launcher-stage-'));
    home = mkdtempSync(path.join(os.tmpdir(), 'launcher-home-'));
    cpSync(path.join(root, 'installer', 'launcher.mjs'), path.join(stage, 'launcher.mjs'));
    cpSync(path.join(root, 'dist'), path.join(stage, 'dist'), { recursive: true });
    cpSync(path.join(root, 'package.json'), path.join(stage, 'package.json'));
    symlinkSync(path.join(root, 'node_modules'), path.join(stage, 'node_modules'), 'junction');
    return () => {
      rmSync(stage, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    };
  });

  it('answers initialize quickly and lists tools with an unreachable mail server', async () => {
    const child = spawn(process.execPath, [path.join(stage, 'launcher.mjs')], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        CONNECTOR_EMAIL: 'user@example.com',
        CONNECTOR_PASSWORD: 'not-a-real-password',
        CONNECTOR_IMAP_HOST: '10.255.255.1',
        CONNECTOR_IMAP_PORT: '143',
        CONNECTOR_IMAP_TLS: 'starttls',
        CONNECTOR_SMTP_HOST: '10.255.255.1',
        CONNECTOR_SMTP_PORT: '465',
        CONNECTOR_ALLOW_SEND: 'true',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const send = (m: object) => child.stdin.write(JSON.stringify(m) + '\n');
    const waitFor = (id: number) => new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no response to id ${id}; stderr:\n${stderr}`)), 8000);
      const check = () => {
        for (const line of stdout.split('\n')) {
          try {
            const msg = JSON.parse(line);
            if (msg.id === id) { clearTimeout(timer); child.stdout.off('data', check); resolve(msg); return; }
          } catch { /* partial line */ }
        }
      };
      child.stdout.on('data', check);
      check();
    });

    try {
      const started = Date.now();
      send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
      const init = await waitFor(0);
      expect(init.result.serverInfo.name).toBe('imap-mcp-server');
      expect(Date.now() - started).toBeLessThan(8000);

      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const list = await waitFor(1);
      const names = list.result.tools.map((t: { name: string }) => t.name);
      expect(names).toContain('imap_send_email');
      expect(names).not.toContain('imap_delete_email');

      expect(stderr).toMatch(/\[connector pid \d+\] starting/);
      expect(stderr).not.toContain('not-a-real-password');
      // Nothing dialled out during startup.
      expect(stderr).not.toMatch(/\[(IMAP|SMTP)\] .*connecting|verifying/);
    } finally {
      child.kill();
    }
  }, 20_000);
});
