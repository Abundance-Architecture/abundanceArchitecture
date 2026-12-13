// North American numbers → "(123) 456-7890"; anything else (leading +, extensions, other lengths) kept as typed.
// Same rule as server/src/lib/phone.ts.
export function formatPhone(raw: string | null | undefined): string {
  const s = (raw ?? '').trim().replace(/\s+/g, ' ');
  if (!s || s.startsWith('+') || /[a-z]/i.test(s)) return s;
  let digits = s.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (digits.length !== 10) return s;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}
