import { en } from './en';
import { zh, type Wording } from './zh';

export type Locale = 'zh' | 'en';
export type Vars = Record<string, string | number>;

export const LOCALES: readonly { code: Locale; name: string }[] = [
  { code: 'zh', name: '中文' },
  { code: 'en', name: 'English' },
];

/** Dotted paths of every string in the dictionary, e.g. "ext.verb.install". */
type Paths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${Paths<T[K]>}`;
}[keyof T & string];

export type TextKey = Paths<Wording>;

/** Dictionaries are nested for readability and looked up through a flat table. */
function flatten(node: object, prefix: string, into: Map<string, string>): Map<string, string> {
  for (const [name, value] of Object.entries(node)) {
    if (typeof value === 'string') into.set(prefix + name, value);
    else flatten(value, `${prefix}${name}.`, into);
  }
  return into;
}

const TABLES: Record<Locale, Map<string, string>> = {
  zh: flatten(zh, '', new Map()),
  en: flatten(en, '', new Map()),
};

export function pickLocale(wanted: string | undefined | null): Locale {
  return wanted === 'en' || wanted === 'zh' ? wanted : 'zh';
}

export function localeForSystem(systemLocale: string): Locale {
  return systemLocale.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function isTextKey(candidate: string): candidate is TextKey {
  return TABLES.zh.has(candidate);
}

export function translate(locale: Locale, key: TextKey, vars?: Vars): string {
  const template = TABLES[locale].get(key) ?? TABLES.zh.get(key) ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/**
 * A short line shown on a session card. Text produced by Switchboard itself is stored as a key so it
 * follows the UI language; text coming from the agent (a prompt, a notification) is stored verbatim.
 */
export type Note =
  | { kind: 'keyed'; key: TextKey; vars?: Vars }
  | { kind: 'prompt'; text: string }
  | { kind: 'plain'; text: string };

export const keyed = (key: TextKey, vars?: Vars): Note => ({ kind: 'keyed', key, vars });

export function renderNote(locale: Locale, note: Note | null | undefined): string {
  if (!note) return '';
  switch (note.kind) {
    case 'keyed':
      return isTextKey(note.key) ? translate(locale, note.key, note.vars) : '';
    case 'prompt':
      return `▶ ${note.text}`;
    default:
      return note.text;
  }
}
