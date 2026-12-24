// src/lib/email/html.ts
// HTML email handling (email v2 part 3):
//  - prepareInboundHtml: received mail → a safe standalone document for the admin's sandboxed <iframe srcdoc>.
//    Scripts, forms, event handlers and unknown schemes are removed; remote images are blocked until the admin
//    asks for them (they're often tracking pixels); quoted history is cut where we can find it.
//  - cleanComposedHtml: rich-editor output (Inbox compose/reply, signatures) → a small allowlist with inline
//    styles, so it renders the same in mail clients that ignore <style>.
//  - htmlToText: the plain-text part / searchable text for either.
// Package: sanitize-html, pinned ~2.17 (2.18+ needs Node 22; local dev is Node 20).

import sanitizeHtml from 'sanitize-html';
import { brand } from '../brand';

// ─── HTML → text ──────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Readable plain text from HTML: paragraphs, line breaks, "- " list items, links as "text (url)". */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, href: string, inner: string) => {
        const label = inner.replace(/<[^>]+>/g, '').trim();
        const url = decodeEntities(href).replace(/^mailto:/i, '');
        return !label || label === url || decodeEntities(label) === url ? url : `${label} (${url})`;
      })
      .replace(/\s*\n\s*/g, ' ') // source newlines are just whitespace in HTML
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<\/(p|h[1-6]|blockquote|ul|ol|table)\s*>/gi, '\n\n')
      .replace(/<\/(div|tr)\s*>/gi, '\n')
      .replace(/<hr\b[^>]*>/gi, '\n---\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\u00a0/g, ' ')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ─── Inbound display ──────────────────────────────────────────────────────────

/** Where quoted history starts: Gmail, Apple Mail, Outlook (desktop + web), Yahoo, Thunderbird, our own replies. */
const QUOTE_START = new RegExp(
  '<(?:div|blockquote|hr)\\b[^>]*(?:' + [
    'class\\s*=\\s*["\'][^"\']*\\bgmail_quote\\b',
    'type\\s*=\\s*["\']?cite\\b',
    'id\\s*=\\s*["\']?(?:divRplyFwdMsg|appendonsend|mail-editor-reference-message-container|stopSpelling)\\b',
    'class\\s*=\\s*["\'][^"\']*\\b(?:yahoo_quoted|moz-cite-prefix|aa_quote)\\b', // aa_quote: our own replies
  ].join('|') + ')[^>]*>',
  'i',
);

export interface PreparedHtml {
  /** A full HTML document for <iframe srcdoc> */
  html: string;
  /** Quoted history was found (and cut, unless asked to keep it) */
  hasQuoted: boolean;
  /** Remote images found (and blocked, unless asked to load them) */
  remoteImages: number;
}

const INBOUND_TAGS = [
  ...sanitizeHtml.defaults.allowedTags,
  'img', 'style', 'font', 'center', 'span', 'del', 'ins', 'small', 'big', 'u', 's', 'strike', 'sub', 'sup', 'tt',
];

/** Received HTML as a safe document. Remote images load only with `images`; quoted history shows only with `quoted`. */
export function prepareInboundHtml(
  raw: string,
  opts: { images?: boolean; quoted?: boolean; /** cid (lowercase) → data: URI, from the message's files (part 4) */ inline?: Map<string, string> } = {},
): PreparedHtml {
  let source = raw;
  let hasQuoted = false;
  const cut = source.search(QUOTE_START);
  // Only a real cut: something new must be left above the quote (a bare forward keeps everything)
  if (cut > 0 && htmlToText(source.slice(0, cut)).length > 0) {
    hasQuoted = true;
    if (!opts.quoted) source = source.slice(0, cut); // the parser closes whatever the cut left open
  }

  let remoteImages = 0;
  const body = sanitizeHtml(source, {
    allowedTags: INBOUND_TAGS,
    // Mail layout lives in style/width/align/bgcolor attributes and <style> blocks. Safe here: the frame runs no
    // scripts and its CSP blocks every network fetch the admin didn't ask for.
    allowVulnerableTags: true,
    allowedAttributes: {
      '*': ['style', 'class', 'id', 'align', 'valign', 'width', 'height', 'bgcolor', 'color', 'border', 'dir', 'lang', 'title'],
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height'],
      font: ['face', 'size', 'color'],
      table: ['cellpadding', 'cellspacing'],
      td: ['colspan', 'rowspan', 'nowrap'],
      th: ['colspan', 'rowspan', 'nowrap'],
      ol: ['start', 'type'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
    allowProtocolRelative: false,
    // Removed tags whose text goes too: form controls ("Log in" buttons) mean nothing once the form is gone
    nonTextTags: ['script', 'textarea', 'option', 'noscript', 'title', 'button', 'select', 'label'],
    transformTags: {
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
      img: (tagName, attribs) => {
        const src = attribs.src?.trim() ?? '';
        // Embedded pictures (cid:) come from the message's own files: shown without "Load images" (no tracking)
        if (/^cid:/i.test(src)) {
          const data = opts.inline?.get(src.slice(4).replace(/^<|>$/g, '').toLowerCase());
          return data ? { tagName, attribs: { ...attribs, src: data } } : { tagName: 'span', attribs: {} };
        }
        // Relative or junk addresses can never load: drop the tag, no broken-image icon
        if (!/^(https?:|data:image\/)/i.test(src)) return { tagName: 'span', attribs: {} };
        const remote = /^https?:/i.test(src);
        if (remote) remoteImages++;
        if (remote && !opts.images) {
          const { src: _src, ...rest } = attribs;
          return { tagName, attribs: { ...rest, alt: attribs.alt || '' } };
        }
        return { tagName, attribs };
      },
    },
  });

  // CSP is the second wall: nothing loads but data: images (+ remote images/fonts when asked), no scripts at all
  const remote = opts.images ? ' https:' : '';
  const csp = `default-src 'none'; img-src data:${remote}; style-src 'unsafe-inline'; font-src data:${remote}; form-action 'none'`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<base target="_blank">
<style>
  html,body{margin:0;padding:0;background:#fff}
  body{padding:4px 2px;font-family:${brand.fonts.sans};font-size:14px;line-height:1.5;color:#222;overflow-wrap:anywhere}
  img{max-width:100%;height:auto}
  table{max-width:100%}
  blockquote{margin:0 0 0 4px;padding-left:10px;border-left:2px solid #ddd;color:#555}
  pre{white-space:pre-wrap}
</style></head><body>${body}</body></html>`;
  return { html, hasQuoted, remoteImages };
}

// ─── Composed mail ────────────────────────────────────────────────────────────

const LINK_STYLE = `color:${brand.colors.accent};text-decoration:underline;`;
const COMPOSED_STYLE: Record<string, string> = {
  p: 'margin:0 0 14px;',
  h2: 'margin:18px 0 10px;font-size:19px;line-height:1.3;',
  h3: 'margin:16px 0 8px;font-size:16px;line-height:1.3;',
  ul: 'margin:0 0 14px;padding-left:24px;',
  ol: 'margin:0 0 14px;padding-left:24px;',
  li: 'margin:0 0 4px;',
  blockquote: `margin:0 0 14px;padding:0 0 0 12px;border-left:2px solid ${brand.colors.rule};color:${brand.colors.inkLight};`,
  pre: 'margin:0 0 14px;padding:10px;background:#f6f6f4;border-radius:4px;white-space:pre-wrap;font-family:Menlo,Consolas,monospace;font-size:13px;',
  code: 'font-family:Menlo,Consolas,monospace;font-size:13px;',
  hr: `border:0;border-top:1px solid ${brand.colors.rule};margin:18px 0;`,
  a: LINK_STYLE,
};

/**
 * Editor HTML → email-safe HTML: only the formatting the editor offers, inline styles added, links forced to
 * http(s)/mailto. Empty paragraphs keep their height (mail clients collapse `<p></p>`).
 */
export function cleanComposedHtml(html: string): string {
  // Pass 1: the allowlist, no attributes but href (incoming style attributes are dropped)
  const allowed = sanitizeHtml(html, {
    allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'a', 'ul', 'ol', 'li', 'blockquote', 'h2', 'h3', 'pre', 'code', 'hr'],
    allowedAttributes: { a: ['href'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    transformTags: { b: 'strong', i: 'em' },
  });
  // Pass 2: our inline styles (a separate pass, since the style filter would also strip styles added in pass 1)
  const withStyle = (tagName: string, attribs: sanitizeHtml.Attributes) => ({
    tagName,
    attribs: { ...attribs, style: COMPOSED_STYLE[tagName] },
  });
  const styled = sanitizeHtml(allowed, {
    allowedTags: false,
    allowedAttributes: false,
    allowVulnerableTags: true, // input is pass 1's output: no script or style tags can be left
    transformTags: Object.fromEntries(Object.keys(COMPOSED_STYLE).map((t) => [t, withStyle])),
  });
  return styled.replace(/<p([^>]*)>\s*<\/p>/g, '<p$1><br></p>').trim();
}

/** True when the editor produced nothing but empty paragraphs. */
export function isBlankHtml(html: string): boolean {
  return htmlToText(html).trim() === '';
}

/** Looks like HTML rather than the older plain/Markdown-link text (signatures saved before part 3). */
export function looksLikeHtml(s: string): boolean {
  return /<(p|br|a|strong|em|div|ul|ol|span)\b[^>]*>/i.test(s);
}
