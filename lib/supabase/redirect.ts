const BLOCKED_PREFIXES = ['/login', '/auth'];

/**
 * Validates a `next` redirect target: same-origin and not back into the auth
 * flow itself (which would loop). `new URL(next, origin)` also neutralizes
 * protocol-relative targets like `//evil.com` — those resolve to a different
 * origin and get rejected below.
 */
export function safeNext(next: string | null | undefined, origin: string): string {
  if (next) {
    try {
      const url = new URL(next, origin);
      // Dot segments can normalize "/..//evil.com" to "//evil.com", which the caller would read
      // as another host. Collapse before the auth-flow check so it can't be skipped that way either.
      const path = url.pathname.replace(/^\/{2,}/, '/');
      const inAuthFlow = BLOCKED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
      if (url.origin === origin && !inAuthFlow) {
        return `${path}${url.search}`;
      }
    } catch {
      // malformed — fall through to the default
    }
  }
  return '/plans';
}
