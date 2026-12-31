import { describe, it, expect } from 'vitest';
import { normalizeWhitespace } from '../src/services/html-to-markdown.js';
import { SpamService } from '../src/services/spam-service.js';
import { stripAngleBrackets, trimEndChars } from '../src/utils/trim.js';

const LONG = 1_000_000;
// The old patterns needed minutes for these inputs; the limit is generous for slow CI.
const quickly = <T>(fn: () => T): T => {
  const start = performance.now();
  const result = fn();
  expect(performance.now() - start).toBeLessThan(2000);
  return result;
};

describe('patterns that run on email content', () => {
  it('trims as before', () => {
    expect(trimEndChars('a b \t ', ' \t')).toBe('a b');
    expect(stripAngleBrackets(' << id@x > >> ')).toBe('id@x >');
    expect(stripAngleBrackets('< id@x >')).toBe('id@x');
    expect(normalizeWhitespace('a  \n \t\n\n\nb \t')).toBe('a\n\nb');
  });

  it('stays fast on long runs of the same character', () => {
    expect(quickly(() => normalizeWhitespace(`a${' '.repeat(LONG)}x`))).toHaveLength(LONG + 2);
    expect(quickly(() => stripAngleBrackets(`a${'>'.repeat(LONG)}x`))).toHaveLength(LONG + 2);
    const spam = new SpamService();
    for (const from of ['<'.repeat(LONG), 'a'.repeat(LONG)]) quickly(() => spam.checkEmail(from));
  });

  it('still reads both address forms', () => {
    const spam = new SpamService();
    expect(spam.checkEmail('Someone <a@mailinator.com>').isSpam).toBe(true);
    expect(spam.checkEmail('mail from a@mailinator.com today').isSpam).toBe(true);
  });
});
