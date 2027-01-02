import http from 'node:http';
import type { AddressInfo } from 'node:net';
import dns from 'node:dns';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPageTitle, isAllowedUrl, isPublicAddress, titleFromHtml } from './pageTitle';

afterEach(() => void vi.restoreAllMocks());

describe('isPublicAddress', () => {
  it.each(['8.8.8.8', '157.240.1.1', '2a03:2880:f12f:83:face:b00c:0:25de'])('allows %s', (ip) =>
    expect(isPublicAddress(ip)).toBe(true),
  );
  it.each([
    '127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '255.255.255.255', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1', 'fd00::1', '64:ff9b::a00:1',
    '2002:7f00:1::', 'nonsense',
  ])('blocks %s', (ip) => expect(isPublicAddress(ip)).toBe(false));
});

describe('isAllowedUrl', () => {
  it.each(['https://example.com/a', 'http://8.8.8.8/'])('allows %s', (u) => expect(isAllowedUrl(new URL(u))).toBe(true));
  it.each([
    'file:///etc/passwd', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/',
    'http://[::ffff:127.0.0.1]/', 'https://example.com:8443/', 'https://user:pw@example.com/',
  ])('refuses %s', (u) => expect(isAllowedUrl(new URL(u))).toBe(false));
});

describe('titleFromHtml', () => {
  it('prefers og:title, in either attribute order, and decodes entities', () => {
    const html = '<title>Instagram</title><meta content="Food &amp; Caf&#xe9;s" property="og:title">';
    expect(titleFromHtml(html, 'www.instagram.com')).toBe('Food & Cafés');
  });
  it('keeps an apostrophe inside a double-quoted title', () => {
    expect(titleFromHtml(`<meta property="og:title" content="Jan's guide">`, 'x.com')).toBe("Jan's guide");
  });
  it('falls back to <title>', () => expect(titleFromHtml('<title>\n Bandung \n guide</title>', 'x.com')).toBe('Bandung guide'));
  it.each(['<meta ', '<title ', '<meta property=og:title ', '<meta' + ' property='.repeat(200)])(
    'scans 1 MB of unclosed "%s" quickly',
    (tag) => {
      const html = tag.repeat(Math.ceil(1_000_000 / tag.length));
      const start = performance.now();
      expect(titleFromHtml(html, 'x.com')).toBeNull();
      expect(performance.now() - start).toBeLessThan(1000);
    },
  );
  it('ignores the bare site name, login walls and pages without a title', () => {
    expect(titleFromHtml('<title>Instagram</title>', 'www.instagram.com')).toBeNull();
    expect(titleFromHtml('<title>Login • Instagram</title>', 'www.instagram.com')).toBeNull();
    expect(titleFromHtml('<p>hi</p>', 'x.com')).toBeNull();
  });
});

it('does not connect when a public name resolves to a private address', async () => {
  let hits = 0;
  const server = http.createServer((_, res) => {
    hits++;
    res.end('<title>secret</title>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { address } = server.address() as AddressInfo;
  const lookup = vi.spyOn(dns, 'lookup').mockImplementation(((_h: string, _o: object, cb: (e: null, a: object[]) => void) =>
    cb(null, [{ address, family: 4 }])) as never);
  expect(await fetchPageTitle('http://rebind.example/')).toBeNull();
  expect(lookup).toHaveBeenCalled();
  expect(hits).toBe(0);
  server.close();
});
