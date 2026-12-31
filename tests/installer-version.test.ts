import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import { compareVersions, parseTag, highestEarlier, assertAbove, bumpPatch, findClientFile } from '../installer/version.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('installer release versions', () => {
  it('orders versions like semver', () => {
    expect(compareVersions('2.3.0', '2.2.0')).toBeGreaterThan(0);
    expect(compareVersions('2.10.0', '2.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.2', '2.2.0')).toBeLessThan(0);
    expect(compareVersions('2.3.0-rc.1', '2.3.0')).toBeLessThan(0);
    expect(compareVersions('2.3.0-rc.2', '2.3.0-rc.10')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('parses release tags', () => {
    expect(parseTag('client-ramatex-2.3.0')).toMatchObject({ kind: 'client', client: 'ramatex', version: '2.3.0' });
    expect(parseTag('client-acme-corp-1.0.0-rc.1')).toMatchObject({ client: 'acme-corp', version: '1.0.0-rc.1' });
    expect(parseTag('mcpb-v2.3.0')).toMatchObject({ kind: 'generic', version: '2.3.0' });
    expect(parseTag('v2.3.0')).toBeNull();
  });

  it('takes the floor and earlier tags of the same client only', () => {
    const tags = ['client-ramatex-0.1.0', 'client-ramatex-2.3.0', 'client-acme-9.0.0', 'client-ramatex-2.4.0'];
    expect(highestEarlier({ prefix: 'client-ramatex-', floor: '2.2.0', tags, excludeTag: 'client-ramatex-2.4.0' })).toBe('2.3.0');
    expect(highestEarlier({ prefix: 'client-ramatex-', floor: '2.2.0', tags: ['client-ramatex-0.1.0'] })).toBe('2.2.0');
    expect(highestEarlier({ prefix: 'client-new-', floor: null, tags })).toBeNull();
  });

  it('rejects a version that is not above every earlier release', () => {
    expect(() => assertAbove('0.1.2', '2.2.0', 'Client "ramatex"')).toThrow(/must be higher than 2\.2\.0.*e\.g\. 2\.2\.1/);
    expect(() => assertAbove('2.2.0', '2.2.0', 'x')).toThrow(/must be higher/);
    expect(() => assertAbove('2.3.0', '2.2.0', 'x')).not.toThrow();
    expect(() => assertAbove('1.0.0', null, 'x')).not.toThrow();
    expect(bumpPatch('2.3.0-rc.1')).toBe('2.3.0');
  });

  it('finds client files only inside installer/clients', () => {
    expect(findClientFile('example')).toMatch(/clients[\\/]example\.json$/);
    expect(findClientFile('../../package')).toBeNull();
    expect(findClientFile('missing')).toBeNull();
  });

  it('example client config documents version_floor', () => {
    const example = JSON.parse(readFileSync(path.resolve(__dirname, '../installer/clients/example.json'), 'utf8'));
    expect(example).toHaveProperty('version_floor');
  });
});
