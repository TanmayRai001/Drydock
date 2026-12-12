import { LIMITS } from "./protocol";

export type BodyResult = { ok: true; target: string } | { ok: false; status: 400 | 413 | 415; reason: string };

/**
 * Read and validate the JSON body of POST /api/scan without ever buffering more than
 * LIMITS.maxBodyBytes, whether or not the client sent a truthful Content-Length.
 */
export async function readScanBody(request: Request): Promise<BodyResult> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return { ok: false, status: 415, reason: "Content-Type must be application/json." };

  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= LIMITS.maxBodyBytes)) {
    return { ok: false, status: 413, reason: "Request body is too large." };
  }

  const raw = await readCapped(request, LIMITS.maxBodyBytes);
  if (raw === null) return { ok: false, status: 413, reason: "Request body is too large." };

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, reason: "Request body is not valid JSON." };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, status: 400, reason: "Request body must be a JSON object." };
  }
  const target = (data as Record<string, unknown>).target;
  if (typeof target !== "string" || target.trim() === "") {
    return { ok: false, status: 400, reason: "\"target\" must be a non-empty string." };
  }
  if (target.length > LIMITS.maxTargetChars) {
    return { ok: false, status: 400, reason: `"target" must be at most ${LIMITS.maxTargetChars} characters.` };
  }
  return { ok: true, target };
}

async function readCapped(request: Request, max: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buf = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return "\u0000invalid"; // not UTF-8: JSON.parse rejects it below
  }
}
