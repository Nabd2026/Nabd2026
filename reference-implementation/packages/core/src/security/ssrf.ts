import { isIP } from 'node:net';

export class SsrfError extends Error {
  readonly code: string;
  constructor(code: string) { super(`Blocked outbound URL: ${code}`); this.name = 'SsrfError'; this.code = code; }
}

const ipv4ToInt = (ip: string): number => {
  const p = ip.split('.').map(Number);
  return (((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0);
};
const V4_BLOCKS: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const inV4 = (ip: number, base: string, bits: number): boolean => {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((ip & mask) >>> 0) === ((ipv4ToInt(base) & mask) >>> 0);
};

function expandIPv6(input: string): number[] | null {
  let s = input.split('%')[0]!;
  if (s.includes('.')) { // embedded IPv4 (::ffff:1.2.3.4)
    const colon = s.lastIndexOf(':');
    const v4 = s.slice(colon + 1);
    if (isIP(v4) !== 4) return null;
    const n = ipv4ToInt(v4);
    s = `${s.slice(0, colon + 1)}${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const fill = parts.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (parts.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array<string>(fill).fill('0'), ...tail];
  if (all.length !== 8) return null;
  const nums = all.map((x) => parseInt(x, 16));
  return nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff) ? null : nums;
}

/** True for loopback, private, link-local (cloud metadata 169.254.169.254), CGNAT, multicast, reserved, NAT64 and unparseable addresses. */
export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return V4_BLOCKS.some(([b, n]) => inV4(ipv4ToInt(ip), b, n));
  if (v !== 6) return true; // not an IP at all → unsafe
  const h = expandIPv6(ip);
  if (!h) return true;
  if (h.every((x) => x === 0)) return true; // ::
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1
  if ((h[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((h[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0]! & 0xff00) === 0xff00) return true; // multicast
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return isPrivateIp(`${h[6]! >> 8}.${h[6]! & 255}.${h[7]! >> 8}.${h[7]! & 255}`); // v4-mapped
  if (h[0] === 0x64 && h[1] === 0xff9b) return true; // NAT64
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // documentation
  return false;
}

export type SafeUrlOptions = {
  /** Inject DNS (node:dns/promises lookup with {all:true}); tests use a fake. */
  resolve: (hostname: string) => Promise<string[]>;
  allowedPorts?: readonly number[];
  allowedHosts?: readonly string[];
};

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain'];

/**
 * Validates a user-supplied outbound URL (custom AI endpoint, notification webhook).
 * Returns the validated IPs: the caller MUST connect to one of them (pin) to defeat DNS rebinding,
 * and must disable redirects (or re-validate every hop).
 */
export async function assertSafeOutboundUrl(raw: string, opts: SafeUrlOptions): Promise<{ url: URL; ips: string[] }> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new SsrfError('BAD_URL'); }
  if (url.protocol !== 'https:') throw new SsrfError('SCHEME_NOT_HTTPS');
  if (url.username || url.password) throw new SsrfError('CREDENTIALS_IN_URL');
  const port = url.port ? Number(url.port) : 443;
  if (!(opts.allowedPorts ?? [443]).includes(port)) throw new SsrfError('PORT_NOT_ALLOWED');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (opts.allowedHosts && !opts.allowedHosts.includes(host)) throw new SsrfError('HOST_NOT_ALLOWED');
  if (host === 'localhost' || host === 'metadata.google.internal' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) throw new SsrfError('BLOCKED_HOST');
  const ips = isIP(host) ? [host] : await opts.resolve(host);
  if (ips.length === 0) throw new SsrfError('NO_DNS_RESULT');
  if (ips.some(isPrivateIp)) throw new SsrfError('PRIVATE_ADDRESS'); // ALL results must be public
  return { url, ips };
}
