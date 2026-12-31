// HTML -> Markdown conversion for email bodies.
//
// Why this exists: imap_get_email used to return the raw text/html part, which for a single
// marketing mail can be ~119k characters of <style>/markup/tracking. That crossed the MCP->LLM
// boundary and blew the token budget. This module turns the HTML into compact Markdown so the
// raw HTML never leaves the server.
//
// Turndown (+ gfm plugin) does the heavy lifting; the custom rules below tune it for email:
//   - strip <style>/<script>/<head>/<title>/<noscript>
//   - drop hidden / preheader nodes (display:none, max-height:0, font-size:0, opacity:0, ...)
//   - render <img> as its alt text only (e.g. Amazon product names live in alt), drop the image
//   - shorten tracking URLs and drop empty/mailto-duplicate anchors
//   - collapse invisible spacer chars and blank-line runs
//
// Rule precedence note: Turndown's addRule() *prepends* (so user rules win over the built-in
// CommonMark rules), but remove() appends to a separate list that is only consulted AFTER the
// main rule array. A <p style="display:none"> therefore matches the built-in paragraph rule
// before any remove()-registered filter, so hidden-stripping MUST go through addRule(), not
// remove(). Verified empirically (turndown 7.2.x).

import { trimEndChars } from '../utils/trim.js';
// @ts-expect-error its type file declares no module
import domino from '@mixmark-io/domino';
import TurndownService from 'turndown';
import gfmPlugin from 'turndown-plugin-gfm';

// Use ONLY the strikethrough plugin, not the full gfm bundle. The gfm `tables` plugin registers
// a turndownService.keep() for any table without a <th> heading row (lib line ~132), i.e. it
// emits the raw HTML for that table. Marketing emails are built almost entirely from nested
// LAYOUT tables (no heading row), so the full gfm bundle would leak raw HTML for the typical
// email. We instead flatten tables to plain blocks (see the table rules below).
const { strikethrough } = gfmPlugin;

// zero-width / invisible / formatting chars used as preheader spacers in marketing mail
// (mirrors _INVISIBLE in _Tools/scripts/mail-body-clean.py; incl. U+00AD soft hyphen, U+034F).
// Written as ASCII \u escapes on purpose: some of these (e.g. U+2028) are line terminators and
// would break a regex literal written with the raw characters.
const INVISIBLE_CODE_POINTS = [
  0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180e,
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029,
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2060, 0x2061, 0x2062, 0x2063, 0x2064,
  0x2066, 0x2067, 0x2068, 0x2069, 0x206a, 0x206b, 0x206c, 0x206d, 0x206e, 0x206f,
  0xfeff,
];
const INVISIBLE = new RegExp(
  '[' + INVISIBLE_CODE_POINTS.map((c) => '\\u' + c.toString(16).padStart(4, '0')).join('') + ']',
  'g',
);
const NBSP = /\u00a0/g;

// Turndown trims its output with /\s+$/, whose run time grows with the square of the longest
// whitespace run. Real mail stays far below this limit; a crafted one could block the server.
const MAX_WHITESPACE_RUN = 200;

function capWhitespace(text: string): string {
  return text.replaceAll(/(\s{200})\s+/g, '$1');
}

/** The node after `node` in document order, within `root`. */
function nextInDocument(node: any, root: any): any {
  if (node.firstChild) return node.firstChild;
  let up = node;
  while (up !== root && !up.nextSibling) up = up.parentNode;
  return up === root ? null : up.nextSibling;
}

/**
 * Parse the HTML the way Turndown does, then shorten whitespace runs in place. Runs are counted
 * across elements, so <br><br>... and <span>&nbsp;</span>... are covered as well as plain text.
 */
function parseWithCappedWhitespace(html: string): any {
  const doc = domino.createDocument(`<x-turndown id="turndown-root">${html}</x-turndown>`);
  const root: any = doc.getElementById('turndown-root');
  let run = 0;
  let node: any = root;
  while (node) {
    const next = nextInDocument(node, root);
    if (node.nodeName === 'BR') {
      if (++run > MAX_WHITESPACE_RUN) node.remove();
    } else if (node.nodeType === 3) {
      const text: string = node.data;
      const lead = text.length - text.trimStart().length;
      const capped = capWhitespace(text.slice(Math.max(0, Math.min(lead, run + lead - MAX_WHITESPACE_RUN))));
      if (capped.length !== text.length) node.data = capped;
      const trail = capped.length - capped.trimEnd().length;
      run = trail === capped.length ? run + trail : trail;
    }
    node = next;
  }
  return root;
}

function isHidden(node: any): boolean {
  if (!node || typeof node.getAttribute !== 'function') return false;
  const style = (node.getAttribute('style') || '').replace(/\s+/g, '').toLowerCase();
  if (!style) return false;
  return /display:none|visibility:hidden|(?:max-height|font-size|line-height|opacity):0(?![.\d])/.test(style);
}

function buildService(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
  });

  td.use(strikethrough);

  // Tags whose content is never readable body text.
  td.remove(['style', 'script', 'head', 'title', 'noscript']);

  // Flatten tables to plain blocks. Email tables are overwhelmingly layout scaffolding; rendering
  // them as a GFM grid is noise, and (see import note) the gfm tables plugin would keep them as
  // raw HTML. table/thead/tbody/tfoot/tr are transparent (emit their content); each cell becomes
  // its own block so cell text never glues together. addRule prepends, so these win over both the
  // built-in handling and any plugin rule.
  td.addRule('flattenTableContainers', {
    filter: ['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'col', 'caption'],
    replacement: (content: string) => content,
  });
  td.addRule('flattenTableCell', {
    filter: ['th', 'td'],
    replacement: (content: string) => {
      const t = content.trim();
      return t ? t + '\n\n' : '';
    },
  });

  // Hidden / preheader subtrees. Must be addRule (prepends -> precedence) so it preempts the
  // built-in paragraph/div handling. replacement returns '' to discard the rendered subtree.
  td.addRule('stripHidden', {
    filter: (node: any) => isHidden(node),
    replacement: () => '',
  });

  // Ordered list items, numbered like Turndown does. Its own rule searches the whole list again
  // for every item, which makes very long lists slow.
  const positions = new WeakMap<object, Map<unknown, number>>();
  td.addRule('orderedListItem', {
    filter: (node: any) => node.nodeName === 'LI' && node.parentNode?.nodeName === 'OL',
    replacement: (content: string, node: any) => {
      const list = node.parentNode;
      let position = positions.get(list);
      if (!position) {
        position = new Map();
        for (let el = list.firstElementChild; el; el = el.nextElementSibling) position.set(el, position.size);
        positions.set(list, position);
      }
      const prefix = `${Number(list.getAttribute('start') || 1) + (position.get(node) ?? 0)}.  `;
      const body = trimEndChars(content.replace(/^\n+/, ''), '\n') + (content.endsWith('\n') ? '\n' : '');
      return prefix + body.replaceAll('\n', '\n' + ' '.repeat(prefix.length)) + (node.nextSibling ? '\n' : '');
    },
  });

  // Images: keep only the alt text (product names, captions); drop the <img> itself.
  td.addRule('imgAlt', {
    filter: 'img',
    replacement: (_content: string, node: any) => {
      const alt = capWhitespace((node.getAttribute('alt') || '').trim());
      return alt || '';
    },
  });

  // Links: shorten tracking URLs, drop empty/mailto-duplicate anchors.
  td.addRule('shortLink', {
    filter: (node: any) => node.nodeName === 'A' && !!node.getAttribute('href'),
    replacement: (content: string, node: any) => {
      const text = content.trim();
      if (!text) return '';
      let href = capWhitespace((node.getAttribute('href') || '').trim());
      if (!href || href.startsWith('mailto:')) return text;
      if (href.length > 100) href = href.split(/[?#]/)[0]; // drop query/fragment (almost always tracking)
      if (!href || href === text) return text;
      return `[${text}](${href})`;
    },
  });

  return td;
}

// Module singleton: rules are static, the service is stateless across conversions.
const service = buildService();

/**
 * Convert an HTML email body to compact Markdown.
 * Returns '' for empty/whitespace-only input. Never throws on conversion failure: on error it
 * falls back to a crude tag-strip so the caller always gets readable text.
 */
export function htmlToMarkdown(html: string | null | undefined): string {
  if (!html || !html.trim()) return '';
  let md: string;
  try {
    md = service.turndown(parseWithCappedWhitespace(html));
  } catch {
    // Defensive fallback: strip tags so a converter bug never blanks the body entirely.
    md = html.replaceAll(/<[^<>]+>/g, ' ');
  }
  return normalizeWhitespace(md);
}

/** Collapse invisible spacer chars, NBSP, and excess blank lines; trim each line. */
export function normalizeWhitespace(text: string): string {
  let t = text.replaceAll(INVISIBLE, '').replaceAll(NBSP, ' ');
  t = t
    .split('\n')
    .map((line) => trimEndChars(line, ' \t'))
    .join('\n');
  t = t.replaceAll(/\n{3,}/g, '\n\n');
  return t.trim();
}
