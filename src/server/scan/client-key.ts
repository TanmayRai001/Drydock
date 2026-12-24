import { isIP } from "node:net";

/**
 * Derive a rate-limit key for the caller.
 *
 * X-Forwarded-For is a comma-separated list that every proxy appends to. The left-most
 * entry is the original client, but a client can send its own X-Forwarded-For, so the
 * left-most entry is only trustworthy when the edge proxy replaces the header (most
 * hosting platforms do). Set DRYDOCK_PROXY_HOPS=N when N trusted proxies append to the
 * header instead: the key is then taken N entries from the right, which a client cannot forge.
 *
 * Some hosts put a varying number of proxies in front of the app, so counting does not work.
 * There, set DRYDOCK_CLIENT_IP_HEADER to a header that the outermost proxy always overwrites
 * (Cloudflare's cf-connecting-ip). Only that header is then read. Never set it to a header the
 * proxy passes through unchanged, or a client can pick its own key.
 *
 * Entries that are not valid IP addresses are ignored. IPv6 addresses are reduced to their
 * /64 prefix, because one host usually controls a whole /64 and could otherwise rotate
 * addresses to dodge the limit. When no usable address is found, every such caller shares
 * one "unknown" bucket, which errs on the side of limiting.
 */
export function clientKey(headers: Headers): string {
  const trusted = process.env.DRYDOCK_CLIENT_IP_HEADER?.trim();
  if (trusted) {
    // No fallback: a request without it did not come through the proxy that sets it.
    const value = /^[A-Za-z0-9-]+$/.test(trusted) ? headers.get(trusted) : null;
    return (value && normalizeIp(value.trim())) || "unknown";
  }

  const hops = Math.max(0, Math.min(10, Number.parseInt(process.env.DRYDOCK_PROXY_HOPS ?? "0", 10) || 0));
  const xff = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // Count from the right on the whole list: the trusted entries are the last ones. (Capping the
  // list first, as an earlier version did, let a client push the real address out of the window
  // by sending more than 20 forged entries, and pick its own key.)
  const candidate = hops > 0 ? xff[xff.length - hops] : xff[0];
  const fromXff = candidate ? normalizeIp(candidate) : null;
  if (fromXff) return fromXff;
  // With trusted proxies configured, a missing or bad entry means the request did not come
  // through them, so X-Real-IP is as forgeable as anything else the client sent.
  if (hops > 0) return "unknown";

  const real = headers.get("x-real-ip");
  const fromReal = real ? normalizeIp(real.trim()) : null;
  if (fromReal) return fromReal;

  return "unknown";
}

function normalizeIp(value: string): string | null {
  let v = value;
  // "[2001:db8::1]:443" and "203.0.113.7:51234" carry a port.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracketed) v = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(v)) v = v.slice(0, v.lastIndexOf(":"));
  if (v.toLowerCase().startsWith("::ffff:") && isIP(v.slice(7)) === 4) v = v.slice(7);

  const family = isIP(v);
  if (family === 4) return v;
  if (family === 6) return `${ipv6Prefix64(v)}::/64`;
  return null;
}

function ipv6Prefix64(addr: string): string {
  const [head, tail = ""] = addr.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = addr.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return groups
    .slice(0, 4)
    .map((g) => (Number.parseInt(g || "0", 16) || 0).toString(16))
    .join(":");
}
