import { ipBucket } from './ip-bucket';

describe('ipBucket', () => {
  it('keeps IPv4 and unwraps IPv4-mapped IPv6', () => {
    expect(ipBucket('203.0.113.7')).toBe('203.0.113.7');
    expect(ipBucket('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('groups IPv6 by /64', () => {
    expect(ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(ipBucket('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(ipBucket('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipBucket('[2001:DB8:1:2::9]')).toBe('2001:db8:1:2::/64');
  });

  it('handles missing input', () => {
    expect(ipBucket(undefined)).toBe('unknown');
  });
});
