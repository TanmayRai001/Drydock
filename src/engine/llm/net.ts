/**
 * Outbound network safety for the AI layer.
 *
 * The fix API takes a base URL from the browser for "openai-compatible" providers, so without
 * care it would let anyone use this server as a proxy into its own network (cloud metadata at
 * 169.254.169.254, an admin panel on localhost, a database on 10.x). Three layers stop that:
 *
 * 1. `validateRemoteBaseUrl` rejects anything that is not https on port 443 with a public-looking
 *    DNS name: no IP literals in any notation, no userinfo, no localhost or internal suffixes,
 *    and, if the operator set SHIPCHECK_AI_HOSTS, only hosts on that list.
 * 2. `guardedFetch` resolves the name itself and refuses to connect when any resolved address is
 *    private, loopback, link-local, reserved or otherwise non-public. The check runs inside the
 *    socket's own DNS lookup, so the address that was checked is the address that is used (no
 *    DNS-rebinding gap between "check" and "connect").
 * 3. Redirects are never followed (a public host could otherwise bounce us to an internal one).
 */
import dns from "node:dns";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { AiError } from "./errors";

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

// ---------------------------------------------------------------------------------------------
// IP classification

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => acc * 256 + Number(part), 0);
}

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
];

function isPublicV4(ip: string): boolean {
  const n = v4ToInt(ip);
  for (const [base, bits] of V4_BLOCKED) {
    const size = 2 ** (32 - bits);
    const start = v4ToInt(base);
    if (n >= start && n < start + size) return false;
  }
  return true;
}

/** Expand an IPv6 address to 8 groups of 16-bit numbers. Returns null if it can't be parsed. */
function v6Groups(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const zone = addr.indexOf("%");
  if (zone >= 0) addr = addr.slice(0, zone);
  // Trailing dotted IPv4 (e.g. ::ffff:127.0.0.1) becomes two groups.
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (v4) {
    if (isIP(v4[1]) !== 4) return null;
    const n = v4ToInt(v4[1]);
    addr = addr.slice(0, v4.index) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail].map((g) => Number.parseInt(g, 16));
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

function isPublicV6(ip: string): boolean {
  const g = v6Groups(ip);
  if (!g) return false;
  // Only global unicast (2000::/3) can be public.
  if ((g[0] & 0xe000) !== 0x2000) {
    return false; // ::, ::1, ::ffff:0:0/96 (mapped v4), 64:ff9b::/96 (NAT64), fc00::/7, fe80::/10, ff00::/8 ...
  }
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x2001 && g[1] < 0x0200) return false; // 2001::/23 IETF special purpose, incl. Teredo
  if (g[0] === 0x2002) return false; // 6to4: embeds an arbitrary IPv4 address
  return true;
}

/** True only for addresses that are routable on the public internet. Unknown input is not public. */
export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPublicV4(ip);
  if (family === 6) return isPublicV6(ip);
  return false;
}

// ---------------------------------------------------------------------------------------------
// Base URL validation for client-supplied endpoints

const BLOCKED_SUFFIXES = [
  "localhost",
  "local",
  "localdomain",
  "internal",
  "intranet",
  "lan",
  "home",
  "corp",
  "private",
  "test",
  "invalid",
  "example",
  "home.arpa",
  "in-addr.arpa",
  "ip6.arpa",
  "onion",
];

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export interface UrlCheck {
  ok: boolean;
  /** Normalised base URL without a trailing slash, when ok. */
  url?: string;
  hostname?: string;
  reason?: string;
}

/** Parse SHIPCHECK_AI_HOSTS: comma-separated host names; "*.example.com" allows subdomains. */
export function parseHostAllowList(raw: string | undefined): string[] | null {
  if (!raw || !raw.trim()) return null;
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);
}

function hostAllowed(host: string, allow: string[]): boolean {
  return allow.some((entry) => (entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : host === entry));
}

/**
 * Validate a base URL for an OpenAI-compatible endpoint supplied by a client. Messages never echo
 * the URL back (it may contain credentials the user pasted by mistake).
 */
export function validateRemoteBaseUrl(raw: unknown, allowList: string[] | null): UrlCheck {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, reason: "Enter the provider's base URL, for example https://api.example.com/v1." };
  if (raw.length > 300) return { ok: false, reason: "The base URL is too long." };
  if (/[\u0000- \u007f\\]/.test(raw.trim())) return { ok: false, reason: "The base URL contains characters that aren't allowed." };

  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "The base URL isn't a valid URL." };
  }
  if (u.protocol !== "https:") return { ok: false, reason: "The base URL must start with https://." };
  if (u.username || u.password) return { ok: false, reason: "The base URL must not contain a user name or password. Put the key in the API key field." };
  if (u.port !== "") return { ok: false, reason: "The base URL must use the standard https port (443)." };
  if (u.search || u.hash) return { ok: false, reason: "The base URL must not contain a query string or fragment." };

  const host = u.hostname.toLowerCase();
  // WHATWG URL parsing already turns decimal, hex and octal IPv4 forms (2130706433, 0x7f.1) into
  // dotted form, so isIP catches every notation; IPv6 literals keep their brackets.
  if (host.startsWith("[") || isIP(host) !== 0) return { ok: false, reason: "Use the provider's host name, not an IP address." };
  if (host.endsWith(".")) return { ok: false, reason: "The host name must not end with a dot." };
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !/^[a-z][a-z0-9-]*$/.test(labels[labels.length - 1])) {
    return { ok: false, reason: "The base URL needs a public host name such as api.example.com." };
  }
  if (BLOCKED_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) {
    return { ok: false, reason: "That host name points at a local or internal network." };
  }
  if (allowList && !hostAllowed(host, allowList)) {
    return { ok: false, reason: "This server only allows AI providers on its own list of hosts." };
  }

  const path = u.pathname.replace(/\/+$/, "");
  if (path.length > 200 || /%2e|%2f|%5c/i.test(path)) return { ok: false, reason: "The base URL path isn't allowed." };
  return { ok: true, url: `https://${host}${path}`, hostname: host };
}

// ---------------------------------------------------------------------------------------------
// Connect-time DNS guard

export const BLOCKED_CODE = "ESHIPCHECK_BLOCKED_ADDRESS";

type Resolver = (hostname: string, options: dns.LookupAllOptions, cb: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void) => void;

/**
 * A `lookup` for sockets that fails when the name resolves to any non-public address. Exported
 * with an injectable resolver so tests can simulate DNS answers.
 */
export function createSafeLookup(resolve: Resolver = dns.lookup as unknown as Resolver): LookupFunction {
  const lookup = (hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
    resolve(hostname, { family: options.family, hints: options.hints, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0 || list.some((a) => !isPublicIp(a.address))) {
        const e = Object.assign(new Error("Refusing to connect: the host resolves to a non-public address."), { code: BLOCKED_CODE });
        return callback(e);
      }
      if (options.all) callback(null, list);
      else callback(null, list[0].address, list[0].family);
    });
  };
  return lookup as unknown as LookupFunction;
}

const safeLookup = createSafeLookup();

/**
 * fetch-like POST over node:https that uses the guarded lookup, never follows redirects and
 * never uses a shared keep-alive agent. Only used for client-supplied hosts.
 */
export const httpsGuardedFetch: FetchLike = (url, init) =>
  new Promise<Response>((resolve, reject) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      reject(new AiError("bad_request", "The provider URL isn't valid."));
      return;
    }
    if (u.protocol !== "https:") {
      reject(new AiError("provider_not_allowed", "Only https endpoints are allowed."));
      return;
    }
    const headers: Record<string, string> = { ...init.headers };
    if (init.body !== undefined) headers["content-length"] = String(Buffer.byteLength(init.body));
    const req = https.request(
      u,
      { method: init.method, headers, lookup: safeLookup, signal: init.signal, agent: false },
      (res) => {
        const h = new Headers();
        for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
          try {
            h.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
          } catch {
            /* skip headers that the Fetch API considers invalid */
          }
        }
        const status = Math.min(599, Math.max(200, res.statusCode ?? 502));
        const body = status === 204 || status === 304 ? null : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);
        resolve(new Response(body, { status, headers: h }));
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });

/**
 * Transport seam. Production code reads these at call time; tests replace them with mocks.
 * `fetch` is for fixed or operator-configured URLs (Anthropic, Ollama); `guardedFetch` is for
 * client-supplied hosts.
 */
export const transport: { fetch: FetchLike; guardedFetch: FetchLike } = {
  fetch: (url, init) => globalThis.fetch(url, { ...init, redirect: "error" }),
  guardedFetch: httpsGuardedFetch,
};
