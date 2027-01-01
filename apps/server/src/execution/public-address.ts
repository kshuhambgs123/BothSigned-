import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIPv4, isIPv6, type LookupFunction } from 'node:net';

// From the IANA registries of special-purpose addresses.
const reserved4 = new BlockList();
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
]) {
  const [address = '', bits] = range.split('/');
  reserved4.addSubnet(address, Number(bits), 'ipv4');
}
// Public IPv6 addresses are all in 2000::/3. That excludes ::1, private, link-local, multicast,
// IPv4-mapped and translated addresses.
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const reserved6 = new BlockList();
// 2001::/23 includes Teredo, and 2002::/16 is 6to4. Both can carry a private IPv4 address.
reserved6.addSubnet('2001::', 23, 'ipv6');
reserved6.addSubnet('2001:db8::', 32, 'ipv6');
reserved6.addSubnet('2002::', 16, 'ipv6');
reserved6.addSubnet('3fff::', 20, 'ipv6');

/** True for addresses on the open internet. */
export function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) return !reserved4.check(address, 'ipv4');
  if (!isIPv6(address) || address.includes('%')) return false;
  return global6.check(address, 'ipv6') && !reserved6.check(address, 'ipv6');
}

export class PrivateAddress extends Error {}

/** One private address is enough to refuse: it is either a mistake or an attack. */
export const allPublic = (found: LookupAddress[]): boolean =>
  found.length > 0 && found.every((a) => isPublicAddress(a.address));

/**
 * For `lookup` in a request. The connection is made to the very address that was checked, so a
 * name cannot point to a public address for the check and to a private one afterwards.
 */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, found) => {
    if (error) {
      callback(error, '');
      return;
    }
    if (!allPublic(found)) {
      callback(new PrivateAddress('the address is not public'), '');
      return;
    }
    if (options.all) callback(null, found);
    else {
      const [first] = found as [LookupAddress];
      callback(null, first.address, first.family);
    }
  });
};
