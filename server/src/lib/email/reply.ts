// src/lib/email/reply.ts
// Personal-style email for Inbox replies and composed messages: plain paragraphs, signature,
// quoted previous message. Deliberately NOT the branded newsletter layout — one-to-one mail
// should look like a person wrote it (better for readers and for deliverability).

// Part 3: the body (and signature) are HTML from the admin's rich editor, cleaned by cleanComposedHtml; the
// plain-text part is generated from it. Plain text is still accepted (bodyToHtml) for older callers.

import { escapeHtml } from './layout';
import { brand } from '../brand';
import { cleanComposedHtml, htmlToText, looksLikeHtml } from './html';

export interface QuotedMessage {
  fromName: string | null;
  fromEmail: string;
  date: Date;
  text: string;
}

export interface ReplyInput {
  /** Clean HTML (bodyToHtml) */
  bodyHtml: string;
  /** Stored signature: HTML, or the older plain text with [text](url) links */
  signature: string | null;
  quoted?: QuotedMessage | null;
}

const FONT = brand.fonts.sans;
const LINK_STYLE = `color:${brand.colors.accent};text-decoration:underline;`;

// [text](https://…) Markdown links, or bare http(s) URLs
const LINK_PATTERN = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<>"']+/g;

/**
 * Escapes text for HTML and turns links into <a> tags: Markdown `[text](url)` becomes linked text,
 * and bare URLs become clickable. Only http(s) URLs are linked. Newlines become <br>.
 */
export function linkifyHtml(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(LINK_PATTERN)) {
    const start = m.index ?? 0;
    let label = m[1];
    let url = m[2] ?? m[0];
    let trailing = '';
    if (!m[1]) {
      // Bare URL: trailing punctuation usually belongs to the sentence, not the link
      const t = url.match(/[.,;:!?)\]]+$/);
      if (t) { trailing = t[0]; url = url.slice(0, -trailing.length); }
      label = url;
    }
    out += escapeHtml(text.slice(last, start));
    out += `<a href="${escapeHtml(url)}" style="${LINK_STYLE}">${escapeHtml(label)}</a>${escapeHtml(trailing)}`;
    last = start + m[0].length;
  }
  out += escapeHtml(text.slice(last));
  return out.replace(/\n/g, '<br>');
}

function paragraphs(text: string): string {
  return text
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px;">${linkifyHtml(p)}</p>`)
    .join('');
}

function attribution(q: QuotedMessage): string {
  const who = q.fromName ? `${q.fromName} <${q.fromEmail}>` : q.fromEmail;
  const when = q.date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
  return `On ${when}, ${who} wrote:`;
}

/** The message body as clean HTML: editor HTML when given, else plain text as paragraphs with links. */
export function bodyToHtml(input: { html?: string | null; text?: string | null }): string {
  if (input.html?.trim()) return cleanComposedHtml(input.html);
  return input.text?.trim() ? paragraphs(input.text) : '';
}

/** A stored signature as clean HTML (signatures saved before part 3 are plain text with [text](url) links). */
export function signatureToHtml(signature: string | null | undefined): string {
  const sig = signature?.trim();
  if (!sig) return '';
  return looksLikeHtml(sig) ? cleanComposedHtml(sig) : `<p style="margin:0;">${linkifyHtml(sig)}</p>`;
}

export function renderReply({ bodyHtml, signature, quoted }: ReplyInput): { html: string; text: string } {
  const sig = signatureToHtml(signature);
  // class="aa_quote" marks our quoted history, so the admin view collapses it like Gmail's
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:16px;font-family:${FONT};font-size:15px;line-height:1.55;color:${brand.colors.ink};">
${bodyHtml}
${sig ? `<div style="margin:18px 0 0;color:${brand.colors.inkLight};">${sig}</div>` : ''}
${quoted ? `<div class="aa_quote" style="margin-top:24px;color:${brand.colors.inkLight};font-size:14px;">
  <p style="margin:0 0 8px;">${escapeHtml(attribution(quoted))}</p>
  <blockquote style="margin:0;padding:0 0 0 12px;border-left:2px solid ${brand.colors.rule};">${paragraphs(quoted.text)}</blockquote>
</div>` : ''}
</body></html>`;

  const text = [
    htmlToText(bodyHtml),
    ...(sig ? ['', htmlToText(sig)] : []),
    ...(quoted ? ['', attribution(quoted), ...quoted.text.trim().split('\n').map((l) => `> ${l}`)] : []),
  ].join('\n');

  return { html, text };
}

/** "Re: subject" without stacking "Re: Re: …" */
export function replySubject(subject: string): string {
  return /^\s*re:/i.test(subject) ? subject.trim() : `Re: ${subject.trim()}`;
}
