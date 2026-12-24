// src/lib/settings.ts
// Registry of admin-editable settings. Add a setting by adding an entry here — the admin
// Settings page renders it automatically. Secrets (API keys etc.) do NOT belong here;
// they stay in env vars.
//
// Resolution order for a value: saved in DB → env var fallback (if defined) → default.

import { defaultMailbox, mailboxes } from './email/mailboxes';
import { MODELS } from './ai/emailClassifier';

export type SettingType = 'text' | 'multiline' | 'number' | 'select';

export interface SettingOption { value: string; label: string }

/** A select whose choices (and default) come from live data, worked out each time settings are read. */
export interface SettingChoices { default: string | null; options: SettingOption[] }

export interface SettingDefinition {
  key: string;
  group: string;         // section heading on the Settings page
  label: string;
  help: string;
  type: SettingType;
  default: string | null;
  envFallback?: string;  // legacy/bootstrap env var, used only when nothing is saved
  placeholder?: string;
  maxLength?: number;
  options?: readonly SettingOption[]; // type 'select' only
  choices?: () => SettingChoices;     // type 'select' only; overrides default + options
}

/** The definition with live choices filled in (what callers should use). */
export function resolveDefinition(def: SettingDefinition): SettingDefinition {
  if (!def.choices) return def;
  const { default: dflt, options } = def.choices();
  const { choices: _omit, ...rest } = def;
  return { ...rest, default: dflt, options };
}

export const SETTINGS = [
  {
    key: 'inbox.defaultFrom',
    group: 'Inbox',
    label: 'Default From address',
    help: 'The mailbox new emails are sent from unless you pick another in Compose. Replies always go out from the mailbox the conversation lives in.',
    type: 'select',
    default: null,
    // Active mailboxes; the default is the site mailbox
    choices: () => ({
      default: defaultMailbox().key,
      options: mailboxes().map((m) => ({ value: m.key, label: `${m.name} <${m.address}>` })),
    }),
  },
  {
    key: 'newsletter.postalAddress',
    group: 'Newsletter',
    label: 'Postal address',
    help: 'Shown in every newsletter footer. US law (CAN-SPAM) requires a valid physical postal address — a PO box or mailbox service is fine. Newsletters can’t be sent until this is set.',
    type: 'multiline',
    default: null,
    envFallback: 'NEWSLETTER_POSTAL_ADDRESS',
    placeholder: 'Abundance Architecture\nPO Box 123\nCity, ST 12345',
    maxLength: 300,
  },
  // Signatures moved onto each mailbox (Settings → Mailboxes). Old `inbox.signature*` rows seed them once.
  {
    key: 'spam.mode',
    group: 'Spam filter',
    label: 'Spam filter',
    help: 'Screens new mail from senders you haven’t dealt with: hard rules (failed authentication, programs or macro files attached), then an AI check. “Log only” records what it would do on each conversation without moving anything: use it for a week to check its judgment before switching it on. Your allow/block lists apply in every mode.',
    type: 'select',
    default: 'off',
    options: [
      { value: 'off', label: 'Off' },
      { value: 'log', label: 'Log only (shows its verdict, moves nothing)' },
      { value: 'on', label: 'On (moves spam and phishing to Spam)' },
    ],
  },
  {
    key: 'spam.model',
    group: 'Spam filter',
    label: 'AI model',
    help: 'Which model reads first-contact mail. Only mail from strangers is sent to it (to the Anthropic API); people you’ve replied to, subscribers and group members are never screened.',
    type: 'select',
    default: MODELS[0].value,
    options: MODELS,
  },
  {
    key: 'spam.threshold',
    group: 'Spam filter',
    label: 'How sure before moving to Spam',
    help: 'The AI rates how sure it is. Mail rated spam or phishing at this level or above goes to Spam; anything less sure stays in the Inbox with the AI’s note.',
    type: 'select',
    default: '0.7',
    options: [
      { value: '0.6', label: '60% (catches more, more mistakes)' },
      { value: '0.7', label: '70% (recommended)' },
      { value: '0.8', label: '80%' },
      { value: '0.9', label: '90% (only clear cases)' },
    ],
  },
] as const satisfies readonly SettingDefinition[];

export type SettingKey = (typeof SETTINGS)[number]['key'];

export function settingDefinition(key: string): SettingDefinition | undefined {
  const def = (SETTINGS as readonly SettingDefinition[]).find((s) => s.key === key);
  return def && resolveDefinition(def);
}
