import dns from 'node:dns';
import net from 'node:net';
import { BlockedDestinationError, ValidationError } from './errors.js';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'instance-data',
]);

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet'];

/** Cloud metadata endpoints are never reachable, even in permissive mode. */
const METADATA_ADDRESSES = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'fd00:ec2::254',
  '::ffff:169.254.169.254',
]);

export function isMetadataAddress(address) {
  return METADATA_ADDRESSES.has(String(address ?? '').toLowerCase());
}

/**
 * Global outbound policy. Private/loopback destinations are always blocked unless the operator
 * explicitly opts in (self-hosted LAN sources / integration tests). Production validation in
 * config/env.js rejects that opt-in for NODE_ENV=production.
 */
let policy = { allowPrivateDestinations: false };

export function configureSsrfPolicy({ allowPrivateDestinations = false } = {}) {
  policy = { allowPrivateDestinations: Boolean(allowPrivateDestinations) };
}

export function getSsrfPolicy() {
  return { ...policy };
}

/**
 * Private / reserved IPv4 ranges. Written out explicitly rather than using a CIDR library so the
 * rules are auditable and dependency-free.
 */
const PRIVATE_IPV4_RANGES = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

export function isPrivateIPv4(ip) {
  if (net.isIPv4(ip) === false) return false;
  const value = ipv4ToInt(ip);
  return PRIVATE_IPV4_RANGES.some(([range, bits]) => {
    const base = ipv4ToInt(range);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) === (base & mask);
  });
}

export function isPrivateIPv6(ip) {
  if (net.isIPv6(ip) === false) return false;
  const normalized = ip.toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true; // link-local fe80::/10
  }
  if (/^f[cd][0-9a-f]{2}:/.test(normalized)) return true; // unique local fc00::/7
  if (normalized.startsWith('ff')) return true; // multicast
  // IPv4-mapped addresses (::ffff:127.0.0.1)
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return false;
}

export function isPrivateAddress(address) {
  return isPrivateIPv4(address) || isPrivateIPv6(address);
}

function hostnameIsBlockedLiteral(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (policy.allowPrivateDestinations) {
    // Even in permissive mode, cloud metadata endpoints stay blocked.
    if (host === 'metadata.google.internal' || host === 'instance-data') return true;
    return false;
  }
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  // Single-label hostnames (e.g. "redis", "api") resolve internally in most deployments.
  if (!host.includes('.') && net.isIP(host) === 0) return true;
  return false;
}

function normalizeHostPattern(pattern) {
  return String(pattern).trim().toLowerCase().replace(/\.$/, '');
}

/** Matches `example.com` exactly, or `*.example.com` as a sub-domain wildcard. */
export function hostMatchesAllowed(hostname, allowedHosts) {
  const host = normalizeHostPattern(hostname);
  return allowedHosts.some((pattern) => {
    const rule = normalizeHostPattern(pattern);
    if (rule.startsWith('*.')) {
      const base = rule.slice(2);
      return host === base || host.endsWith(`.${base}`);
    }
    return host === rule;
  });
}

function parseUrl(input) {
  if (typeof input !== 'string') {
    throw new ValidationError('A media URL string is required.', { field: 'url', received: typeof input });
  }
  const trimmed = input.trim();
  if (!trimmed) throw new ValidationError('The media URL is empty.', { field: 'url' });
  if (trimmed.length > 2048) throw new ValidationError('The media URL is too long.', { field: 'url', maxLength: 2048 });
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    throw new ValidationError('The media URL contains whitespace or control characters.', { field: 'url' });
  }

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ValidationError('That does not look like a valid URL. Include the https:// prefix.', { field: 'url' });
  }
  return url;
}

/**
 * Validates an *outbound* URL before any network access:
 * protocol allowlist, no embedded credentials, no private/loopback/metadata destinations,
 * optional strict hostname allowlist (used for provider media CDNs).
 *
 * @param {string} input
 * @param {{ allowedHosts?: string[], allowHttp?: boolean, field?: string }} [options]
 * @returns {URL}
 */
export function assertSafeRemoteUrl(input, { allowedHosts, allowHttp = false, field = 'url' } = {}) {
  const url = parseUrl(input);

  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new ValidationError(`Only https URLs are allowed (received "${url.protocol}").`, { field });
  }
  if (url.username || url.password) {
    throw new BlockedDestinationError('URLs containing embedded credentials are rejected.', { field });
  }
  // Non-standard ports are rejected unless the operator opted into LAN sources, which commonly
  // run on custom ports (e.g. a self-hosted media server).
  if (url.port && url.port !== '443' && url.port !== '80' && !policy.allowPrivateDestinations) {
    throw new BlockedDestinationError('Non-standard ports are rejected for outbound requests.', { field, port: url.port });
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');

  if (hostnameIsBlockedLiteral(hostname)) {
    throw new BlockedDestinationError('Requests to local, private or internal hostnames are blocked.', { field, hostname });
  }
  if (isMetadataAddress(hostname)) {
    throw new BlockedDestinationError('Cloud metadata endpoints are always blocked.', { field, hostname });
  }
  if (net.isIP(hostname) !== 0 && isPrivateAddress(hostname) && !policy.allowPrivateDestinations) {
    throw new BlockedDestinationError('Requests to private IP addresses are blocked.', { field, hostname });
  }
  if (allowedHosts && allowedHosts.length > 0 && !hostMatchesAllowed(hostname, allowedHosts)) {
    throw new BlockedDestinationError('The URL host is not in this provider\'s allowlist.', {
      field,
      hostname,
      allowedHosts,
    });
  }
  return url;
}

/**
 * DNS-aware lookup for outbound sockets. Rejects the connection if *any* resolved address is
 * private, which closes the DNS-rebinding gap that a string check alone leaves open.
 */
export function createGuardedLookup({ allowedHosts } = {}) {
  return (hostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    const lookupOptions = typeof options === 'function' ? {} : options ?? {};

    if (hostnameIsBlockedLiteral(hostname)) {
      cb(new BlockedDestinationError('DNS lookup blocked for an internal hostname.', { hostname }));
      return;
    }
    const literalFamily = net.isIP(hostname);
    if (literalFamily !== 0) {
      if (isMetadataAddress(hostname) || (isPrivateAddress(hostname) && !policy.allowPrivateDestinations)) {
        cb(new BlockedDestinationError('DNS lookup blocked for a private address.', { hostname }));
        return;
      }
      cb(null, hostname, literalFamily);
      return;
    }

    dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) {
        cb(error);
        return;
      }
      if (!addresses || addresses.length === 0) {
        cb(Object.assign(new Error(`DNS resolution returned no addresses for ${hostname}`), { code: 'ENOTFOUND' }));
        return;
      }
      const blocked = addresses.find(
        (entry) => isMetadataAddress(entry.address) || (!policy.allowPrivateDestinations && isPrivateAddress(entry.address)),
      );
      if (blocked) {
        cb(new BlockedDestinationError('DNS resolved to a private address; request blocked.', {
          hostname,
          address: blocked.address,
        }));
        return;
      }
      const allowlistOk = !allowedHosts || allowedHosts.length === 0 || hostMatchesAllowed(hostname, allowedHosts);
      if (!allowlistOk) {
        cb(new BlockedDestinationError('The URL host is not in this provider\'s allowlist.', { hostname }));
        return;
      }
      const preferred = lookupOptions.family === 6
        ? addresses.find((entry) => entry.family === 6)
        : lookupOptions.family === 4
          ? addresses.find((entry) => entry.family === 4)
          : addresses[0];

      if (!preferred) {
        cb(Object.assign(new Error(`No address of the requested family for ${hostname}`), { code: 'ENOTFOUND' }));
        return;
      }
      if (lookupOptions.all) {
        cb(null, addresses);
        return;
      }
      cb(null, preferred.address, preferred.family);
    });
  };
}
