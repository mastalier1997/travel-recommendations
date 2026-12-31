import { describe, expect, it } from 'vitest';
import { place } from '@/lib/fixtures/place';
import { isLocated, placeName } from './place';

const base = place({ id: 'p', addedAt: '2026-08-01T09:00:00.000Z', name: 'Nishiki Market', lat: 0, lon: 0 });

describe('placeName', () => {
  it('uses the typed line only for an unresolved place', () => {
    expect(placeName({ ...base, raw: 'that market', status: 'confirmed' })).toBe('Nishiki Market');
    expect(placeName({ ...base, raw: 'that market', status: 'manual' })).toBe('Nishiki Market');
    expect(placeName({ ...base, raw: 'that market', status: 'unresolved' })).toBe('that market');
  });
});

describe('isLocated', () => {
  it('needs both coordinates, and counts 0 as one', () => {
    expect(isLocated(base)).toBe(true);
    expect(isLocated({ ...base, lat: null })).toBe(false);
    expect(isLocated({ ...base, lon: null })).toBe(false);
  });
});
