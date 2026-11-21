import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * Fetches a page or picture from the public web on behalf of a user, and nothing else: no private,
 * loopback, link-local or otherwise internal address, checked on the address actually connected to
 * (so a DNS answer that changes between check and connect can't slip through), on every redirect.
 */

// Every range that isn't the public internet. Loopback is marked so tests can serve pages from this machine.
// No rule for IPv4-mapped IPv6 (::ffff:0:0/96): Node's BlockList checks those against the IPv4 rules (and would
// match every IPv4 address against such a rule).
const INTERNAL: Array<[network: string, prefix: number, type: "ipv4" | "ipv6", loopback?: true]> = [
  ["0.0.0.0", 8, "ipv4"], ["10.0.0.0", 8, "ipv4"], ["100.64.0.0", 10, "ipv4"], ["127.0.0.0", 8, "ipv4", true], ["169.254.0.0", 16, "ipv4"],
  ["172.16.0.0", 12, "ipv4"], ["192.0.0.0", 24, "ipv4"], ["192.0.2.0", 24, "ipv4"], ["192.168.0.0", 16, "ipv4"], ["198.18.0.0", 15, "ipv4"],
  ["198.51.100.0", 24, "ipv4"], ["203.0.113.0", 24, "ipv4"], ["224.0.0.0", 4, "ipv4"], ["240.0.0.0", 4, "ipv4"],
  ["::", 96, "ipv6"], ["::1", 128, "ipv6", true], ["64:ff9b::", 96, "ipv6"], ["100::", 64, "ipv6"],
  ["2001:db8::", 32, "ipv6"], ["fc00::", 7, "ipv6"], ["fe80::", 10, "ipv6"], ["fec0::", 10, "ipv6"], ["ff00::", 8, "ipv6"],
  ["::ffff:0:0:0", 96, "ipv6"], ["64:ff9b:1::", 48, "ipv6"], ["2002::", 16, "ipv6"],
];

function blockList(loopback: boolean) {
  const list = new BlockList();
  for (const [network, prefix, type, isLoopback] of INTERNAL) if (loopback || !isLoopback) list.addSubnet(network, prefix, type);
  return list;
}
const internal = blockList(true);
const internalButLoopback = blockList(false);

export class BlockedAddressError extends Error {
  constructor(readonly host: string) {
    super(`Refused to fetch an internal address (${host}).`);
  }
}

const isBlocked = (list: BlockList, address: string) => list.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");

/** True for any address that isn't on the public internet. */
export const isInternal = (address: string) => isBlocked(internal, address);

/** Resolves like the system resolver, but refuses the whole name if any address it gives is internal. */
const guardedLookup = (list: BlockList): LookupFunction => (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error, "", 0);
    if (addresses.length === 0 || addresses.some((entry) => isBlocked(list, entry.address))) return callback(new BlockedAddressError(hostname), "", 0);
    if (options.all) return (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export interface FetchOptions {
  /** Bytes to read at most. */
  maxBytes: number;
  /** "truncate" keeps the first `maxBytes` (a page's head holds what matters); "drop" gives up on the file. */
  overflow: "truncate" | "drop";
  accept: string;
  timeoutMs?: number;
  /** Test only: let the request reach this machine, on any port. */
  allowLoopback?: boolean;
}

export interface Fetched {
  /** Where the content finally came from, after redirects. */
  url: string;
  status: number;
  contentType: string;
  /** Set when the server compressed the body anyway (we never ask it to). */
  contentEncoding: string;
  body: Buffer;
  truncated: boolean;
}

const HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "accept-language": "en-US,en;q=0.9",
};
const MAX_REDIRECTS = 5;

/** Only plain web addresses on the standard ports (tests serve from a random port on this machine). */
function checkUrl(url: URL, list: BlockList, anyPort: boolean) {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new BlockedAddressError(url.href);
  if (url.port !== "" && !anyPort) throw new BlockedAddressError(url.host);
  if (url.username || url.password) throw new BlockedAddressError(url.host);
  // An address written as a number never goes through the resolver, so check it here.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlocked(list, host)) throw new BlockedAddressError(host);
}

function request(url: URL, list: BlockList, accept: string, signal: AbortSignal): Promise<IncomingMessage> {
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const outgoing = transport.request(url, { headers: { ...HEADERS, accept }, lookup: guardedLookup(list), signal }, resolve);
    outgoing.on("error", reject);
    outgoing.end();
  });
}

async function readBody(response: IncomingMessage, { maxBytes, overflow }: FetchOptions): Promise<{ body: Buffer; truncated: boolean } | null> {
  const declared = Number(response.headers["content-length"]);
  if (overflow === "drop" && declared > maxBytes) {
    response.destroy();
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    if (size + chunk.length > maxBytes) {
      response.destroy();
      if (overflow === "drop") return null;
      chunks.push(chunk.subarray(0, maxBytes - size));
      return { body: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(chunk);
    size += chunk.length;
  }
  return { body: Buffer.concat(chunks), truncated: false };
}

/**
 * GETs a public URL, following up to five redirects itself (each one checked like the first), within
 * `timeoutMs` overall. Returns null when the file is too big to keep (overflow "drop"). Throws
 * BlockedAddressError for internal addresses, and the network error for anything else.
 */
export async function safeFetch(address: string, options: FetchOptions): Promise<Fetched | null> {
  const list = options.allowLoopback ? internalButLoopback : internal;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 10_000);
  let url = new URL(address);
  for (let hop = 0; ; hop++) {
    checkUrl(url, list, options.allowLoopback === true);
    const response = await request(url, list, options.accept, signal);
    const status = response.statusCode ?? 0;
    const location = response.headers.location;
    if (status >= 300 && status < 400 && location) {
      response.resume(); // don't keep the redirect's body
      if (hop === MAX_REDIRECTS) throw new Error("Too many redirects.");
      url = new URL(location, url);
      continue;
    }
    const read = await readBody(response, options);
    if (!read) return null;
    return { url: url.href, status, contentType: String(response.headers["content-type"] ?? ""), contentEncoding: String(response.headers["content-encoding"] ?? ""), ...read };
  }
}
