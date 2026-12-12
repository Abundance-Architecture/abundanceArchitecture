// What a conversation is called in the admin: its title if renamed, else its subject without Re:/Fwd: prefixes.
export function conversationTitle(c: { title?: string | null; subject: string }): string {
  if (c.title?.trim()) return c.title.trim();
  return c.subject.replace(/^(\s*(re|fw|fwd|aw)\s*(\[\d+\])?\s*:\s*)+/i, '').trim() || '(no subject)';
}
