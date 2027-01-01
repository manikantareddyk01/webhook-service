import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * SSRF protection for endpoint URLs.
 *
 * A webhook service makes HTTP requests to URLs its users choose, so without a
 * check anyone could point an endpoint at 127.0.0.1, the cloud metadata
 * service (169.254.169.254) or a machine on the private network. We reject any
 * URL whose host resolves to a non-public address. The worker must run the same
 * check again at send time (week 3), because DNS can change after registration.
 */

export type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

export const systemResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, order: 'verbatim' });

export interface UrlCheckOptions {
  allowHttp: boolean;
  allowPrivate: boolean;
  resolve: Resolver;
}

export class UrlRejectedError extends Error {
  override readonly name = 'UrlRejectedError';
}

const MAX_URL_LENGTH = 2048;

const blocked = new BlockList();
// IPv4: "this network", private, carrier-grade NAT, loopback, link-local (incl. cloud
// metadata), IETF protocol assignments, documentation, benchmarking, multicast, reserved.
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
// IPv6: unspecified, loopback, NAT64, discard, documentation, unique local, link-local, multicast.
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** IPv4-mapped IPv6 (::ffff:10.0.0.1 or ::ffff:a00:1) is checked as the IPv4 address inside it. */
function mappedIpv4(address: string): string | undefined {
  const lower = address.toLowerCase();
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex?.[1] && hex[2]) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
  }
  return undefined;
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) {
    const v4 = mappedIpv4(address);
    if (v4 !== undefined) return !blocked.check(v4, 'ipv4');
    return !blocked.check(address, 'ipv6');
  }
  return false;
}

/** Returns the normalised URL, or throws UrlRejectedError with a reason safe to show the caller. */
export async function checkEndpointUrl(raw: string, options: UrlCheckOptions): Promise<string> {
  if (raw.length > MAX_URL_LENGTH) {
    throw new UrlRejectedError(`URL is longer than ${MAX_URL_LENGTH} characters`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlRejectedError('URL is not valid');
  }

  if (url.protocol !== 'https:' && !(options.allowHttp && url.protocol === 'http:')) {
    throw new UrlRejectedError(options.allowHttp ? 'URL must use http or https' : 'URL must use https');
  }
  if (url.username !== '' || url.password !== '') {
    throw new UrlRejectedError('URL must not contain a username or password');
  }

  // URL keeps IPv6 literals in brackets: https://[::1]/ has hostname "[::1]".
  const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (hostname === '') {
    throw new UrlRejectedError('URL must have a host');
  }

  if (!options.allowPrivate) {
    let addresses: string[];
    if (isIP(hostname) !== 0) {
      addresses = [hostname];
    } else {
      try {
        addresses = (await options.resolve(hostname)).map((a) => a.address);
      } catch {
        throw new UrlRejectedError(`Host ${hostname} could not be resolved`);
      }
      if (addresses.length === 0) {
        throw new UrlRejectedError(`Host ${hostname} could not be resolved`);
      }
    }
    // Every address must be public: a host with one public and one private record is still unsafe.
    if (!addresses.every(isPublicAddress)) {
      throw new UrlRejectedError('URL must not point to a private, loopback or link-local address');
    }
  }

  return url.toString();
}
