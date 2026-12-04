import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { ManabloxError } from './errors.js';

/**
 * SSRF guard for requests to user-configured URLs (webhooks, plugins such as workflows and AI): no
 * private network, bounded redirects, capped response size.
 */

export interface SafeFetchOptions {
  /** Only for isolated installs that must reach internal hosts. */
  allowPrivateNetwork: boolean;
  /** Private hosts allowed anyway, as `host` or `host:port` (e.g. self-hosted AI). */
  allowHosts?: readonly string[] | undefined;
  maxResponseBytes: number;
  maxRedirects: number;
  /** Swapped in tests. */
  fetch?: typeof fetch;
  /** Swapped in tests; resolves a hostname to its addresses. */
  resolve?: (hostname: string) => Promise<string[]>;
}

/** IPv4 ranges an outbound request must not reach, per the RFCs. */
const PRIVATE_V4: readonly [cidr: string, why: string][] = [
  ['0.0.0.0/8', 'this network'],
  ['10.0.0.0/8', 'private'],
  ['100.64.0.0/10', 'carrier-grade NAT'],
  ['127.0.0.0/8', 'loopback'],
  ['169.254.0.0/16', 'link-local, and with it 169.254.169.254'],
  ['172.16.0.0/12', 'private'],
  ['192.0.0.0/24', 'IETF protocol assignments'],
  ['192.0.2.0/24', 'documentation'],
  ['192.168.0.0/16', 'private'],
  ['198.18.0.0/15', 'benchmarking'],
  ['198.51.100.0/24', 'documentation'],
  ['203.0.113.0/24', 'documentation'],
  ['224.0.0.0/4', 'multicast'],
  ['240.0.0.0/4', 'reserved, and 255.255.255.255 with it'],
];

/** IPv6 ranges an outbound request must not reach, whatever follows the prefix. */
const PRIVATE_V6: readonly [cidr: string, why: string][] = [
  ['::/128', 'unspecified'],
  ['::1/128', 'loopback'],
  ['64:ff9b:1::/48', 'local-use NAT64'],
  ['100::/64', 'discard'],
  ['2001::/32', 'Teredo, which tunnels to an address it hides'],
  ['2001:db8::/32', 'documentation'],
  ['fc00::/7', 'unique-local'],
  ['fe80::/10', 'link-local'],
  ['fec0::/10', 'site-local, deprecated'],
  ['ff00::/8', 'multicast'],
];

function blockListOf(
  ranges: readonly (readonly [cidr: string, why: string])[],
  type: 'ipv4' | 'ipv6',
): BlockList {
  const list = new BlockList();
  for (const [cidr] of ranges) {
    const [network, bits] = cidr.split('/') as [string, string];
    list.addSubnet(network, Number(bits), type);
  }
  return list;
}

const BLOCKED_V4 = blockListOf(PRIVATE_V4, 'ipv4');
const BLOCKED_V6 = blockListOf(PRIVATE_V6, 'ipv6');

/** The eight 16-bit groups of an IPv6 address, or null when it does not parse. */
function ipv6Groups(address: string): number[] | null {
  let text = address;
  const tail: number[] = [];
  // A trailing dotted IPv4 fills the last two groups.
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const parts = (dotted[2] as string).split('.').map(Number);
    if (parts.some((part) => part > 255)) return null;
    const [a, b, c, d] = parts as [number, number, number, number];
    tail.push(a * 256 + b, c * 256 + d);
    text = dotted[1] as string;
    if (!text.endsWith('::')) text = text.slice(0, -1);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groupsOf = (part: string): number[] =>
    part === ''
      ? []
      : part
          .split(':')
          .map((group) =>
            /^[0-9a-f]{1,4}$/i.test(group) ? Number.parseInt(group, 16) : Number.NaN,
          );
  const head = groupsOf(halves[0] as string);
  const rest = halves.length === 2 ? groupsOf(halves[1] as string) : [];
  const wanted = 8 - tail.length;
  const fill = wanted - head.length - rest.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...new Array<number>(Math.max(fill, 0)).fill(0), ...rest, ...tail];
  return groups.some(Number.isNaN) ? null : groups;
}

/**
 * The IPv4 address an IPv6 one carries by its prefix: mapped (`::ffff:0:0/96`), translated
 * (`::ffff:0:0:0/96`), compatible (`::/96`), NAT64 (`64:ff9b::/96`) or 6to4 (`2002::/16`).
 * Only the embedded address decides, so NAT64 on IPv6-only hosts still reaches the internet.
 */
function embeddedIpv4(groups: readonly number[]): string | null {
  const dotted = (high: number, low: number) =>
    `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const zeroTo = (end: number) => groups.slice(0, end).every((group) => group === 0);
  if (zeroTo(5) && g5 === 0xffff) return dotted(g6, g7);
  if (zeroTo(4) && g4 === 0xffff && g5 === 0) return dotted(g6, g7);
  if (zeroTo(6)) return dotted(g6, g7);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return dotted(g6, g7);
  }
  if (g0 === 0x2002) return dotted(g1, g2);
  return null;
}

/**
 * Whether an outbound request must not reach `address`: private, loopback, link-local and the
 * other special-purpose ranges, for IPv4 and IPv6, and IPv6 forms that carry such an IPv4
 * address. Anything that is not an IP address is a hostname, so `false`.
 */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return BLOCKED_V4.check(address, 'ipv4');
  if (version !== 6) return false;
  // A zone only belongs to link-local addresses.
  if (address.includes('%')) return true;
  const groups = ipv6Groups(address);
  // Unparseable addresses fail closed.
  if (!groups) return true;
  const canonical = groups.map((group) => group.toString(16)).join(':');
  if (BLOCKED_V6.check(canonical, 'ipv6')) return true;
  const embedded = embeddedIpv4(groups);
  return embedded !== null && BLOCKED_V4.check(embedded, 'ipv4');
}

const defaultResolve = async (hostname: string): Promise<string[]> => {
  const results = await lookup(hostname, { all: true });
  return results.map((entry) => entry.address);
};

/** What decides whether a host may be reached. */
export type HostPolicy = Pick<SafeFetchOptions, 'allowPrivateNetwork' | 'allowHosts' | 'resolve'>;

/** Refuses non-http(s) URLs and hosts resolving to private addresses. */
export async function assertAllowedUrl(url: URL, options: HostPolicy): Promise<void> {
  await checkedUrl(url, options);
}

/** `assertAllowedUrl`, answering as `allowedAddresses` does. */
async function checkedUrl(url: URL, options: HostPolicy): Promise<string[] | null> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw ManabloxError.badRequest('net.blocked', { url: url.href, reason: 'protocol' });
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  return allowedAddresses(url.hostname, port, options, { url: url.href });
}

/**
 * A `net.connect` lookup that resolves through the policy's resolver and refuses private
 * addresses, so a connection goes only to an address that was checked: DNS cannot answer one
 * way for the check and another for the connect (rebinding). For undici's and Node's agents.
 */
export function guardedLookup(options: Pick<HostPolicy, 'resolve'>): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    const wanted =
      lookupOptions.family === 'IPv4'
        ? 4
        : lookupOptions.family === 'IPv6'
          ? 6
          : lookupOptions.family;
    resolveOrRefuse(hostname, options)
      .then((addresses) => {
        const blocked = addresses.find(isPrivateAddress);
        if (blocked) {
          throw ManabloxError.badRequest('net.blocked', { host: hostname, address: blocked });
        }
        const entries = addresses
          .map((address) => ({ address, family: isIP(address) }))
          .filter((entry) => !wanted || entry.family === wanted);
        const [first] = entries;
        if (!first)
          throw ManabloxError.badRequest('net.blocked', { host: hostname, reason: 'unresolved' });
        if (lookupOptions.all) callback(null, entries);
        else callback(null, first.address, first.family);
      })
      .catch((error: NodeJS.ErrnoException) => callback(error, '', 0));
  };
}

/**
 * The addresses an outbound connection to `host` may use, for any protocol: an IP literal as
 * given, a name resolved. Refuses private ones; `null` when the policy lets every address
 * through (`allowPrivateNetwork`, or `allowHosts` lists the host), so the caller connects by
 * name. Connecting to a returned address, not the name, keeps DNS from answering differently.
 */
export async function allowedAddresses(
  host: string,
  port: number,
  options: HostPolicy,
  detail: Record<string, unknown> = {},
): Promise<string[] | null> {
  const bare = host.replace(/^\[|\]$/g, '');
  if (options.allowPrivateNetwork || hostListed(bare, port, options.allowHosts)) return null;
  const addresses = isIP(bare) ? [bare] : await resolveOrRefuse(bare, options);
  const blocked = addresses.find(isPrivateAddress);
  if (blocked) {
    throw ManabloxError.badRequest('net.blocked', {
      ...(Object.keys(detail).length ? detail : { host: bare }),
      address: blocked,
    });
  }
  return addresses;
}

/**
 * Whether `allowHosts` lists this host (`host` for any port, `host:port` for one). Compares
 * the parsed hostname so userinfo tricks and trailing dots cannot match.
 */
function hostListed(
  hostname: string,
  port: number,
  allowHosts: readonly string[] | undefined,
): boolean {
  if (!allowHosts?.length) return false;
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  return allowHosts.some((entry) => {
    const value = entry.trim().toLowerCase();
    if (!value) return false;
    // Only `[addr]:port` gives an IPv6 address a port.
    const bareV6 = !value.startsWith('[') && value.split(':').length > 2;
    const match = bareV6 ? [value, value] : /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(value);
    if (!match) return false;
    const [, name, wantedPort] = match;
    return name === host && (!wantedPort || Number(wantedPort) === port);
  });
}

async function resolveOrRefuse(
  host: string,
  options: Pick<SafeFetchOptions, 'resolve'>,
): Promise<string[]> {
  try {
    return await (options.resolve ?? defaultResolve)(host);
  } catch {
    // Unresolvable names fail closed.
    throw ManabloxError.badRequest('net.blocked', { host, reason: 'unresolved' });
  }
}

/** A safe fetch from instance config; `overrides` for callers with other limits. */
export function configuredSafeFetch(
  config: {
    allowPrivateNetwork: boolean;
    maxResponseBytes: number;
    maxRedirects: number;
    allowHosts?: readonly string[] | undefined;
  },
  overrides: Partial<SafeFetchOptions> = {},
): typeof fetch {
  return createSafeFetch({
    allowPrivateNetwork: config.allowPrivateNetwork,
    maxResponseBytes: config.maxResponseBytes,
    maxRedirects: config.maxRedirects,
    ...(config.allowHosts ? { allowHosts: config.allowHosts } : {}),
    ...overrides,
  });
}

/** The headers a request keeps when a redirect takes it to another origin. */
const CROSS_ORIGIN_HEADERS = ['accept', 'accept-language', 'content-type', 'user-agent'];

/**
 * `fetch` with the guards above: each redirect hop is checked and the body is capped. A host
 * the policy checks is connected to through `guardedLookup`, so only a checked address is
 * reached; one it lets through (`allowPrivateNetwork`, `allowHosts`) by name. The caller's
 * signal, and with it its deadline, holds across every hop.
 */
export function createSafeFetch(options: SafeFetchOptions): typeof fetch {
  const pinned = options.fetch ? null : new Agent({ connect: { lookup: guardedLookup(options) } });
  const byName = options.fetch ? null : new Agent();

  async function send(hop: Hop, signal: AbortSignal, checked: boolean): Promise<Response> {
    const init = {
      method: hop.method,
      headers: hop.headers,
      ...(hop.body ? { body: hop.body } : {}),
      redirect: 'manual' as const,
      signal,
    };
    if (options.fetch) return options.fetch(new Request(hop.url, init));
    try {
      const response = await undiciFetch(hop.url, {
        ...init,
        headers: [...hop.headers],
        dispatcher: (checked ? pinned : byName) as Agent,
      });
      return response as unknown as Response;
    } catch (error) {
      // undici wraps a refused lookup as `fetch failed`.
      const cause = (error as { cause?: unknown }).cause;
      throw ManabloxError.is(cause) ? cause : error;
    }
  }

  return async function safeFetch(input, init) {
    const request = new Request(input as string | URL | Request, init);
    // Read once: a 307/308 sends it again.
    let hop: Hop = {
      url: new URL(request.url),
      method: request.method,
      headers: request.headers,
      body: request.body ? await request.arrayBuffer() : null,
    };

    for (let count = 0; ; count++) {
      const { url } = hop;
      const checked = (await checkedUrl(url, options)) !== null;
      const response = await send(hop, request.signal, checked);

      if (![301, 302, 303, 307, 308].includes(response.status)) {
        return capBody(response, options.maxResponseBytes, url);
      }
      if (count >= options.maxRedirects) {
        await response.body?.cancel();
        throw ManabloxError.badRequest('net.tooManyRedirects', {
          url: url.href,
          max: options.maxRedirects,
        });
      }

      const location = response.headers.get('location');
      if (!location) return capBody(response, options.maxResponseBytes, url);
      await response.body?.cancel();
      const next = new URL(location, url);
      // 303, and 301/302 on non-GET, continue as a bodiless GET, as browsers do.
      const drops = response.status !== 307 && response.status !== 308;
      hop = {
        url: next,
        method: drops ? 'GET' : hop.method,
        headers: headersAcross(hop.headers, url, next),
        body: drops ? null : hop.body,
      };
    }
  };
}

/** One request of a redirect chain. */
interface Hop {
  url: URL;
  method: string;
  headers: Headers;
  body: ArrayBuffer | null;
}

/** On a redirect to another origin, only `CROSS_ORIGIN_HEADERS`: no key, token or cookie. */
function headersAcross(headers: Headers, from: URL, to: URL): Headers {
  if (from.origin === to.origin) return headers;
  const kept = new Headers();
  for (const name of CROSS_ORIGIN_HEADERS) {
    const value = headers.get(name);
    if (value !== null) kept.set(name, value);
  }
  return kept;
}

/** Reads at most `max` bytes; fails instead of truncating. */
async function capBody(response: Response, max: number, url: URL): Promise<Response> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) {
    throw ManabloxError.badRequest('net.tooLarge', { url: url.href, max });
  }
  if (!response.body) return response;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw ManabloxError.badRequest('net.tooLarge', { url: url.href, max });
    }
    chunks.push(value);
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
