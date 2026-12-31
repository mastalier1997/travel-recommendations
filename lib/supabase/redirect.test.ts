import { describe, it, expect } from 'vitest';
import { safeNext } from './redirect';

const ORIGIN = 'https://wanderlist.example';

describe('safeNext', () => {
  it('passes through a same-origin path with its query', () => {
    expect(safeNext('/plans/abc123?tab=map', ORIGIN)).toBe('/plans/abc123?tab=map');
  });

  it('falls back to /plans when next is missing', () => {
    expect(safeNext(null, ORIGIN)).toBe('/plans');
    expect(safeNext(undefined, ORIGIN)).toBe('/plans');
  });

  it('rejects a cross-origin target, including protocol-relative ones', () => {
    expect(safeNext('https://evil.example/plans', ORIGIN)).toBe('/plans');
    expect(safeNext('//evil.example/plans', ORIGIN)).toBe('/plans');
  });

  it('refuses to redirect back into the auth flow, which would loop', () => {
    expect(safeNext('/login', ORIGIN)).toBe('/plans');
    expect(safeNext('/login?reason=expired', ORIGIN)).toBe('/plans');
    expect(safeNext('/auth/callback', ORIGIN)).toBe('/plans');
  });

  it('falls back on a malformed absolute URL instead of throwing', () => {
    expect(safeNext('https://', ORIGIN)).toBe('/plans');
  });

  it('never returns a result that resolves to another origin', () => {
    const inputs = [
      '/..//evil.com',
      '/.//evil.com',
      '/%2e%2e//evil.com',
      '/plans/..//evil.com',
      '//evil.com',
      '/\\evil.com',
      '\\\\evil.com',
      '/..\\\\evil.com',
      '/..\\/evil.com',
      '/\t/evil.com',
      '/\n/evil.com',
      '/..\t//evil.com',
      '/..//login',
      `${ORIGIN}//evil.com`,
      `${ORIGIN}/plans/abc123`,
      '/plans/abc123?tab=map',
    ];
    for (const input of inputs) {
      const result = safeNext(input, ORIGIN);
      expect(new URL(result, ORIGIN).origin, JSON.stringify(input)).toBe(ORIGIN);
    }
  });

  it('collapses leading slashes left behind by dot segments', () => {
    expect(safeNext('/..//evil.com', ORIGIN)).toBe('/evil.com');
    expect(safeNext('/.//evil.com?q=1', ORIGIN)).toBe('/evil.com?q=1');
    expect(safeNext(`${ORIGIN}//evil.com`, ORIGIN)).toBe('/evil.com');
    expect(safeNext(`${ORIGIN}/plans/abc123`, ORIGIN)).toBe('/plans/abc123');
  });

  it('cannot bypass the auth-flow block with extra slashes', () => {
    expect(safeNext('/..//login', ORIGIN)).toBe('/plans');
    expect(safeNext('/.//auth/callback', ORIGIN)).toBe('/plans');
    expect(safeNext(`${ORIGIN}//login`, ORIGIN)).toBe('/plans');
  });
});
