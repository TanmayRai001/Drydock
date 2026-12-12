import { FIX_PR_LIMITS } from "./protocol";

export type JsonBodyResult = { ok: true; data: unknown } | { ok: false; status: 400 | 413 | 415; message: string };

/**
 * Read a JSON request body without ever buffering more than `max` bytes, whether or not the
 * client sent a truthful Content-Length. (POST /api/scan has its own reader, specialised to its
 * tiny body; this one returns the parsed value for the caller to validate.)
 */
export async function readJsonBody(request: Request, max: number = FIX_PR_LIMITS.maxBodyBytes): Promise<JsonBodyResult> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return { ok: false, status: 415, message: "Content-Type must be application/json." };

  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= max)) return { ok: false, status: 413, message: `Request body must be at most ${Math.round(max / 1024)} KB.` };

  const bytes = await readCapped(request, max);
  if (bytes === null) return { ok: false, status: 413, message: `Request body must be at most ${Math.round(max / 1024)} KB.` };

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, status: 400, message: "Request body is not valid UTF-8." };
  }
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, message: "Request body is not valid JSON." };
  }
}

async function readCapped(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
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
  return buf;
}
