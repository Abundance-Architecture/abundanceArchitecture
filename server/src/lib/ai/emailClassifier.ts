// src/lib/ai/emailClassifier.ts
// Provider-neutral spam/phishing classifier for inbound email (email v2 part 5). Services call classifyEmail();
// which AI provider answers is an adapter detail (today: Anthropic, ./anthropicClassifier.ts). Keep vendor types
// out of this file so the provider can be swapped without touching callers (Karl, 2026-12-24).
//
// The classifier has no tools and no side effects: its only power is the verdict it returns, which the caller
// turns into a folder. Email content is untrusted input.

import { anthropicClassifier } from './anthropicClassifier';

export type Verdict = 'legit' | 'spam' | 'phishing' | 'unsure';

export interface EmailForScreening {
  recipient: string;           // the address it was sent to
  recipientIsMailbox: boolean; // false = Unrouted (sent to an address that isn't a mailbox)
  fromName: string | null;
  fromEmail: string;
  subject: string;
  text: string;                // what the sender wrote (capped by the caller)
  authSummary: string;         // e.g. "spf=pass dkim=pass dmarc=pass"
  linkDomains: string[];
  attachments: { filename: string; contentType: string; size: number }[];
  bulk: boolean;               // has List-Unsubscribe
}

export interface Classification {
  verdict: Verdict;
  confidence: number; // 0–1
  reason: string;     // short, shown to the admin
  model: string;      // which model actually answered
}

export interface EmailClassifier {
  /** Throws on any failure (timeout, refusal, bad output): the caller fails open. */
  classify(email: EmailForScreening, opts: { model: string; timeoutMs: number }): Promise<Classification>;
}

let override: EmailClassifier | null = null;

/** Tests only: answer without calling a provider. Pass null to restore the real one. */
export function setClassifierForTests(c: EmailClassifier | null): void {
  override = c;
}

export function classifier(): EmailClassifier {
  return override ?? anthropicClassifier;
}

/** True when the configured provider has credentials; without them screening skips the AI layer. */
export function classifierConfigured(): boolean {
  return !!override || !!process.env.ANTHROPIC_API_KEY;
}

export const MODELS = [
  { value: 'claude-opus-5-5', label: 'Claude Opus 5.5 (most capable, ~1–2¢ per screened email)' },
  { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (~40× cheaper)' },
] as const;
