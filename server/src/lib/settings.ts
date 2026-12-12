// src/lib/settings.ts
// Registry of admin-editable settings. Add a setting by adding an entry here — the admin
// Settings page renders it automatically. Secrets (API keys etc.) do NOT belong here;
// they stay in env vars.
//
// Resolution order for a value: saved in DB → env var fallback (if defined) → default.

import { brand } from './brand';

export type SettingType = 'text' | 'multiline' | 'number' | 'select';

export interface SettingOption { value: string; label: string }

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
}

export const SETTINGS = [
  {
    key: 'inbox.defaultFrom',
    group: 'Inbox',
    label: 'Default From address',
    help: 'The mailbox new emails are sent from unless you pick another in Compose. Replies always go out from the mailbox the conversation lives in.',
    type: 'select',
    default: brand.mailboxes[0].key,
    options: brand.mailboxes.map((m) => ({ value: m.key, label: `${m.name} <${m.key}@${brand.domain}>` })),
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
  {
    key: 'inbox.signature',
    group: 'Inbox',
    label: 'Email signature — hello@',
    help: 'Added below every reply and new email sent from hello@ in the Inbox. Links: paste a URL, or use [link text](https://…) to show linked text.',
    type: 'multiline',
    default: '— [Abundance Architecture](https://abundancearchitecture.world)',
    placeholder: 'Karl Zimmer\n[Abundance Architecture](https://abundancearchitecture.world)',
    maxLength: 500,
  },
  {
    key: 'inbox.signature.karl',
    group: 'Inbox',
    label: 'Email signature — karl@',
    help: 'Added below every reply and new email sent from karl@ in the Inbox. Same link format as above.',
    type: 'multiline',
    default: 'Karl Zimmer\n[Abundance Architecture](https://abundancearchitecture.world)',
    placeholder: 'Karl Zimmer\n[Abundance Architecture](https://abundancearchitecture.world)',
    maxLength: 500,
  },
] as const satisfies readonly SettingDefinition[];

export type SettingKey = (typeof SETTINGS)[number]['key'];

export function settingDefinition(key: string): SettingDefinition | undefined {
  return (SETTINGS as readonly SettingDefinition[]).find((s) => s.key === key);
}
