import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import { parseClientConfig, secretName, valuesToMask } from '../installer/client-from-secret.mjs';

const config = {
  client: 'Acme', imap_host: 'imap.acme.example', smtp_host: 'smtp.acme.example',
  email_hint: 'name@acme.example', version_floor: '1.0.0',
};

describe('client settings from a secret', () => {
  it('reads valid settings', () => {
    expect(parseClientConfig(JSON.stringify(config), 'acme')).toEqual(config);
  });

  it('names the secret to add when it is missing', () => {
    expect(secretName('acme-corp')).toBe('MCPB_CLIENT_ACME_CORP');
    expect(() => parseClientConfig('', 'acme-corp')).toThrow(/MCPB_CLIENT_ACME_CORP/);
    expect(() => parseClientConfig(undefined, 'acme')).toThrow(/MCPB_CLIENT_ACME/);
  });

  it('refuses a name that could leave the clients folder', () => {
    expect(() => parseClientConfig(JSON.stringify(config), '../acme')).toThrow(/letters, digits/);
  });

  it('refuses settings without a version floor or server', () => {
    for (const key of ['version_floor', 'imap_host', 'smtp_host']) {
      expect(() => parseClientConfig(JSON.stringify({ ...config, [key]: undefined }), 'acme')).toThrow(key);
    }
  });

  it('never quotes the secret in an error', () => {
    let message = '';
    try { parseClientConfig('{"imap_host":"imap.acme.example"', 'acme'); } catch (err) { message = (err as Error).message; }
    expect(message).toMatch(/not valid JSON/);
    expect(message).not.toContain('imap.acme.example');
  });

  it('masks server names and the email hint', () => {
    expect(valuesToMask(config)).toEqual(['imap.acme.example', 'smtp.acme.example', 'name@acme.example']);
    expect(valuesToMask({ ...config, smtp_host: config.imap_host, email_hint: undefined })).toEqual(['imap.acme.example']);
  });
});
