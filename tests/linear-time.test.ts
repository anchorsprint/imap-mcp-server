import { describe, it, expect } from 'vitest';
import { htmlToMarkdown, normalizeWhitespace } from '../src/services/html-to-markdown.js';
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

  it.each([
    ['non-breaking spaces', `<p>a${'&nbsp;'.repeat(100_000)}x</p>`],
    ['other space entities', `<p>a${'&emsp; '.repeat(50_000)}x</p>`],
    ['line breaks', `a${'<br>'.repeat(40_000)}x`],
    ['spaces split over elements', `a${'<span>&nbsp;</span>'.repeat(20_000)}x`],
    ['breaks and spaces mixed', `a${'<br><i></i>&nbsp;'.repeat(10_000)}x`],
    ['preformatted text', `<pre>a${' '.repeat(100_000)}x</pre>`],
    ['image alt text', `<img alt="a${' '.repeat(100_000)}x">`],
    ['link address', `<a href="a${' '.repeat(100_000)}x">y</a>`],
  ])('converts HTML with a long run of %s quickly', (_name, html) => {
    const md = quickly(() => htmlToMarkdown(html));
    expect(md.length).toBeLessThan(1000);
  });

  it('keeps text around shortened runs and leaves normal spacing alone', () => {
    expect(htmlToMarkdown(`<p>before${'&nbsp;'.repeat(5000)}<b>after</b></p>`)).toMatch(/^before +\*\*after\*\*$/);
    expect(htmlToMarkdown('<p>a&nbsp;&nbsp;&nbsp;b<br><br>c</p>')).toBe('a   b\n\nc');
    expect(htmlToMarkdown('<pre><code>if x:\n    y</code></pre>')).toBe('```\nif x:\n    y\n```');
  });

  it('numbers ordered lists, also long and nested ones', () => {
    expect(htmlToMarkdown('<ol start="3"><li>a</li><li>b<ol><li>c</li></ol></li></ol>')).toBe('3.  a\n4.  b\n    1.  c');
    const md = quickly(() => htmlToMarkdown(`<ol>${'<li>x</li>'.repeat(10_000)}</ol>`));
    expect(md.endsWith('10000.  x')).toBe(true);
  });

  it('still reads both address forms', () => {
    const spam = new SpamService();
    expect(spam.checkEmail('Someone <a@mailinator.com>').isSpam).toBe(true);
    expect(spam.checkEmail('mail from a@mailinator.com today').isSpam).toBe(true);
  });
});
