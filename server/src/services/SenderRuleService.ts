// src/services/SenderRuleService.ts
// Allow/block list for inbound mail, built from the admin's "Not spam" / "Mark as spam".
// A rule's pattern is an address ("x@y.com") or a whole domain ("@y.com"). Address rules win over domain
// rules, so "Not spam" on one sender still works inside a blocked domain.

import { SenderRuleKind } from '@prisma/client';
import prisma from '../db';
import { brand } from '../lib/brand';

export type RuleMatch = { kind: SenderRuleKind; pattern: string } | null;

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1);
}

export async function match(fromEmail: string): Promise<RuleMatch> {
  const address = fromEmail.trim().toLowerCase();
  if (!address.includes('@')) return null;
  const domain = `@${domainOf(address)}`;
  const rules = await prisma.senderRule.findMany({
    where: { siteKey: brand.siteKey, pattern: { in: [address, domain] } },
    select: { kind: true, pattern: true },
  });
  return rules.find((r) => r.pattern === address) ?? rules.find((r) => r.pattern === domain) ?? null;
}

/**
 * Records a rule, replacing any opposite rule for the same pattern. Allowing an address beats a block on its
 * domain (address rules win), so "Not spam" never needs to remove a domain block.
 */
export async function setRule(kind: SenderRuleKind, fromEmail: string, wholeDomain = false, adminId?: string) {
  const address = fromEmail.trim().toLowerCase();
  if (!address.includes('@')) return null;
  const pattern = wholeDomain ? `@${domainOf(address)}` : address;
  if (pattern === `@${brand.domain}`) return null; // never rule on our own domain
  return prisma.senderRule.upsert({
    where: { siteKey_pattern: { siteKey: brand.siteKey, pattern } },
    update: { kind, createdById: adminId ?? null, createdAt: new Date() },
    create: { siteKey: brand.siteKey, kind, pattern, createdById: adminId ?? null },
  });
}

export async function list() {
  return prisma.senderRule.findMany({ where: { siteKey: brand.siteKey }, orderBy: { createdAt: 'desc' } });
}

export async function remove(id: string) {
  await prisma.senderRule.deleteMany({ where: { id, siteKey: brand.siteKey } });
}
