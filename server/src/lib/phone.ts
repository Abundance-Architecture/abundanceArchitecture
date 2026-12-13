// src/lib/phone.ts
// North American numbers → "(123) 456-7890". Anything else (a leading +, extensions, other lengths) is kept as
// typed, only trimmed, so international numbers are never mangled. Mirrored in client/src/phone.ts.

export function formatPhone(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim().replace(/\s+/g, ' ');
  if (!s) return null;
  if (s.startsWith('+') || /[a-z]/i.test(s)) return s;
  let digits = s.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (digits.length !== 10) return s;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}
