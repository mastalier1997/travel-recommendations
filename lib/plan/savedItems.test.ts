import { describe, expect, it } from 'vitest';
import { normalizeSavedItems, parseEntry, siteName, titleFromUrl } from './savedItems';

const INSTAGRAM = 'https://www.instagram.com/popular/bandung-streetwear/';

describe('parseEntry', () => {
  it('saves a bare link under a name taken from its address', () => {
    expect(parseEntry(` ${INSTAGRAM}\n`)).toEqual({ url: INSTAGRAM, title: 'Bandung Streetwear', text: '' });
  });
  it('keeps the text around a link as its note', () => {
    expect(parseEntry(`Look here: ${INSTAGRAM}`)).toMatchObject({ url: INSTAGRAM, text: 'Look here:' });
  });
  it('leaves sentence punctuation out of the link but keeps brackets', () => {
    expect(parseEntry('See https://en.wikipedia.org/wiki/Java_(island).')?.url).toBe(
      'https://en.wikipedia.org/wiki/Java_(island)',
    );
  });
  it('leaves out a bracket that was opened before the link', () => {
    expect(parseEntry('Food (see https://example.com/food-guide).')).toEqual({
      url: 'https://example.com/food-guide',
      title: 'Food Guide',
      text: 'Food (see ).',
    });
  });
  it('accepts an address without https://', () => {
    expect(parseEntry('www.example.com/food-guide')?.url).toBe('https://www.example.com/food-guide');
  });
  it('treats everything else as a note, and nothing as nothing', () => {
    expect(parseEntry('Buy a SIM card')).toEqual({ url: null, title: null, text: 'Buy a SIM card' });
    expect(parseEntry('javascript:alert(1)')?.url).toBeNull();
    expect(parseEntry('http://')?.url).toBeNull();
    expect(parseEntry('  \n')).toBeNull();
  });
});

describe('titleFromUrl', () => {
  it('falls back to the site for ids, bare domains and broken escapes', () => {
    expect(titleFromUrl('https://www.instagram.com/reel/Cx8fQ2k/')).toBe('instagram.com');
    expect(titleFromUrl('https://example.com/')).toBe('example.com');
    expect(titleFromUrl('https://example.com/100%-food')).toBe('100% Food');
  });
});

it('siteName drops www', () => expect(siteName(INSTAGRAM)).toBe('instagram.com'));

describe('normalizeSavedItems', () => {
  it('drops junk and never hands back a non-web link', () => {
    expect(normalizeSavedItems(null)).toEqual([]);
    expect(
      normalizeSavedItems([
        null,
        { text: 'no id' },
        { id: 'a' },
        { id: 'b', url: 'javascript:alert(1)' },
        { id: 'c', url: 'javascript:alert(1)', title: 'x', text: 'kept' },
        { id: 'd', url: INSTAGRAM },
      ]),
    ).toEqual([
      { id: 'c', url: null, title: null, text: 'kept' },
      { id: 'd', url: INSTAGRAM, title: 'Bandung Streetwear', text: '' },
    ]);
  });
});
