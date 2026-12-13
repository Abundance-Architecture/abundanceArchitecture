// src/services/SenderRuleService.ts
// Allow/block list for inbound mail, built from the admin's "Not spam" / "Mark as spam".
// A rule's pattern is an address ("x@y.com") or a whole domain ("@y.com"). Address rules win over domain
// rules, so "Not spam" on one sender still works inside a blocked domain.

import { SenderRuleKind } from '@prisma/client';
import prisma from '../db';
import { brand } from '../lib/brand';

export type RuleMatch = { kind: SenderRuleKind; pattern: string } | null;

/** Domains shared by millions of people: blocking one would block everyone using it */
const SHARED_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net', 'mail.com',
  'yandex.com', 'zoho.com', 'fastmail.com', 'hey.com',
]);

export function isSharedDomain(domain: string): boolean {
  return SHARED_DOMAINS.has(domain.toLowerCase());
}

/** Prisma filter for a sender address, or everyone at its domain */
export function senderFilter(fromEmail: string, wholeDomain: boolean) {
  const address = fromEmail.trim().toLowerCase();
  return wholeDomain ? { endsWith: `@${domainOf(address)}` } : { equals: address };
}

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

/** Drops an ALLOW rule on this exact address, if any */
export async function removeAllow(fromEmail: string) {
  await prisma.senderRule.deleteMany({
    where: { siteKey: brand.siteKey, kind: SenderRuleKind.ALLOW, pattern: fromEmail.trim().toLowerCase() },
  });
}

export async function list() {
  return prisma.senderRule.findMany({ where: { siteKey: brand.siteKey }, orderBy: { createdAt: 'desc' } });
}

export async function remove(id: string) {
  await prisma.senderRule.deleteMany({ where: { id, siteKey: brand.siteKey } });
}
