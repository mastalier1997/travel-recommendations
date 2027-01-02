import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const MAX_BYTES = 1_000_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 6000;

// The address comes from the user, so this server must not be talked into opening
// something only it can reach (localhost, private networks, cloud metadata).
const blockedV4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) blockedV4.addSubnet(net, prefix);

// IPv6 the other way round: only global unicast, minus the ranges that tunnel to IPv4.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const tunnelV6 = new BlockList();
tunnelV6.addSubnet('2001::', 23, 'ipv6');
tunnelV6.addSubnet('2002::', 16, 'ipv6');

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blockedV4.check(ip);
  return family === 6 && globalV6.check(ip, 'ipv6') && !tunnelV6.check(ip, 'ipv6');
}

/** Checked here, not in advance: this is the address the socket then really connects to. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '');
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) {
      return callback(new Error('Not a public address'), '');
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
};

/** Only the normal web ports, and no IP literal that `publicLookup` would never see. */
export function isAllowedUrl(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.port || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return !isIP(host) || isPublicAddress(host);
}

type Page = { redirect: string } | { html: string } | null;

function get(url: URL, signal: AbortSignal): Promise<Page> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.get(
      url,
      {
        signal,
        lookup: publicLookup,
        // No contact address here, unlike lib/geo/user-agent.ts: this goes to any site.
        headers: { 'User-Agent': 'Wanderlist/1', Accept: 'text/html', 'Accept-Encoding': 'identity' },
      },
      (res) => {
        const done = (page: Page) => {
          resolve(page);
          res.destroy();
        };
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) return done({ redirect: res.headers.location });
        const type = res.headers['content-type'] ?? '';
        if (status !== 200 || !/html/i.test(type)) return done(null);

        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => done({ html: decode(Buffer.concat(chunks), type) });
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= MAX_BYTES) finish();
        });
        res.on('end', finish);
        res.on('error', reject);
      },
    );
    req.on('error', reject);
  });
}

function decode(body: Buffer, contentType: string): string {
  const charset = contentType.match(/charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return body.toString('utf8');
  }
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** og:title if there is one, else <title>. Null for a login wall or bot check. */
export function titleFromHtml(html: string, hostname: string): string | null {
  // Tags are bounded on purpose: with an open-ended [^>]* a hostile page full of
  // unclosed tags takes minutes to scan, and blocks the whole server meanwhile.
  const og = html.match(/<meta\b[^<>]{0,2000}?\bproperty=["']?og:title\b[^<>]{0,2000}>/i)?.[0];
  const raw =
    og?.match(/\bcontent=(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find(Boolean) ??
    html.match(/<title\b[^<>]{0,2000}>([^<]*)/i)?.[1];
  const title = raw && decodeEntities(raw).replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!title) return null;
  // "Instagram" for instagram.com says less than the address itself.
  if (hostname.toLowerCase().split('.').includes(title.toLowerCase())) return null;
  if (/^(log ?in|sign ?in|just a moment|access denied|attention required|are you a robot)\b/i.test(title)) return null;
  return title;
}

/** The page's own title, or null when it can't be had for any reason. */
export async function fetchPageTitle(address: string): Promise<string | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    let url = new URL(address);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isAllowedUrl(url)) return null;
      const page = await get(url, signal);
      if (!page) return null;
      if ('html' in page) return titleFromHtml(page.html, url.hostname);
      url = new URL(page.redirect, url);
    }
  } catch {
    // Unreachable, too slow or refused: the caller already has a name from the address.
  }
  return null;
}
