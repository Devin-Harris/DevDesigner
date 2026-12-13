import { isIP } from 'node:net';

/**
 * The address a per-client limit should key on: an IPv4 address as is, an IPv6
 * address by its /64 (one subscriber usually holds a whole /64, so keying on the
 * full address lets them rotate freely). IPv4-mapped IPv6 counts as IPv4.
 */
export function ipBucket(ip: string | undefined | null): string {
  if (!ip) return 'unknown';
  const addr = ip.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (mapped) return mapped[1];
  if (isIP(addr) !== 6) return addr;
  const [head, tail = ''] = addr.split('::');
  const left = head ? head.split(':') : [];
  const right = addr.includes('::') && tail ? tail.split(':') : [];
  const groups = addr.includes('::')
    ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    : left;
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g || '0', 16).toString(16))
    .join(':')}::/64`;
}
