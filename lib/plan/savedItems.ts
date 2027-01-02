import type { SavedItem } from '@/lib/types';

const URL_IN_TEXT = /(?:https?:\/\/|www\.)[^\s<>"]+/i;

/** Parses `value` only if it is a web address; anything else (javascript:, data:) is null. */
function webUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function siteName(url: string): string {
  return webUrl(url)?.hostname.replace(/^www\./, '') ?? '';
}

/** A readable name from the address alone, for when the page's own title can't be read. */
export function titleFromUrl(href: string): string {
  const url = webUrl(href);
  if (!url) return href;
  let slug = url.pathname.split('/').filter(Boolean).pop() ?? '';
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // A stray % in the path: keep it as written.
  }
  const words = slug.replace(/\.\w{2,5}$/, '').replace(/[-_+\s]+/g, ' ').trim();
  // "Cx8fQ2k" is an id, not a name. Several words, or one without digits, reads fine.
  if (!/\p{L}{2}/u.test(words) || (!words.includes(' ') && /\d/.test(words))) return siteName(href);
  return words.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
}

/** Drops what belongs to the sentence, not the link: a final full stop, or a bracket that
 * was opened before the link. Brackets within it stay, as in /wiki/Java_(island). */
function trimLink(link: string): string {
  const last = link.at(-1) ?? '';
  const open = { ')': '(', ']': '[', '}': '{' }[last];
  const unmatched = open && link.split(open).length < link.split(last).length;
  return unmatched || /[.,;:!?]/.test(last) ? trimLink(link.slice(0, -1)) : link;
}

/** What was typed: with a link in it, a link whose note is the rest; otherwise a note. */
export function parseEntry(raw: string): Omit<SavedItem, 'id'> | null {
  const text = raw.trim();
  if (!text) return null;
  const match = trimLink(text.match(URL_IN_TEXT)?.[0] ?? '');
  const url = match && webUrl(/^www\./i.test(match) ? `https://${match}` : match);
  if (!match || !url) return { url: null, title: null, text };
  return { url: url.href, title: titleFromUrl(url.href), text: text.replace(match, '').trim() };
}

/** `saved_items` is jsonb, so it may hold anything; keep only what can be shown safely. */
export function normalizeSavedItems(value: unknown): SavedItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v): SavedItem[] => {
    if (!v || typeof v !== 'object' || typeof v.id !== 'string') return [];
    const url = typeof v.url === 'string' ? (webUrl(v.url)?.href ?? null) : null;
    const text = typeof v.text === 'string' ? v.text : '';
    if (!url && !text) return [];
    const title = url ? (typeof v.title === 'string' && v.title ? v.title : titleFromUrl(url)) : null;
    return [{ id: v.id, url, title, text }];
  });
}
