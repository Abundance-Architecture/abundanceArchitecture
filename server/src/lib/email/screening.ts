// src/lib/email/screening.ts
// Conversation.screening: why a conversation landed in its folder. Shown in the admin; every decision is
// explainable and reversible (Not spam / Mark as spam).

import { ConversationFolder } from '@prisma/client';

export type ScreeningVerdict = 'legit' | 'spam' | 'phishing' | 'unsure' | 'unscreened';

/**
 *  routing  no filter decision: where its address sends it (filter off, or nothing to check)
 *  rules    the allow/block list
 *  manual   Not spam / Mark as spam
 *  trust    a sender you've dealt with (part 5)
 *  auth     failed DMARC (part 5)
 *  files    a program, macro file, disguised program or locked archive attached (part 5)
 *  ai       the AI check (part 5)
 *  error    the AI check failed or wasn't set up: let through (fail open)
 */
export type ScreeningLayer = 'routing' | 'rules' | 'manual' | 'trust' | 'auth' | 'files' | 'ai' | 'error';

export interface Screening {
  verdict: ScreeningVerdict;
  reason: string;
  layer: ScreeningLayer;
  route: ConversationFolder; // where routing alone would put it (Not spam returns it there)
  at: string;
  confidence?: number;       // ai only
  model?: string;            // ai only
  logOnly?: boolean;         // filter in "log only" mode: verdict recorded, nothing moved
  wouldMove?: boolean;       // log only: the filter would have moved it to Spam
}

export const isSpamVerdict = (v: ScreeningVerdict) => v === 'spam' || v === 'phishing';
