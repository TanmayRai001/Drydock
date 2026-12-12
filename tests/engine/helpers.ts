/**
 * Test helpers. Fake secrets are generated at runtime from a seeded PRNG so no
 * realistic-looking secret is ever written literally into the repository.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SourceFile } from "../../src/engine/types";

export const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const LOWER = "abcdefghijklmnopqrstuvwxyz";
export const DIGITS = "0123456789";
export const ALNUM = UPPER + LOWER + DIGITS;
export const HEX = "0123456789abcdef";

/** Deterministic random-looking string of length n from `alphabet`. */
export function fake(n: number, alphabet = ALNUM, seed = 1): string {
  let x = (seed * 2654435761) >>> 0 || 1;
  let out = "";
  for (let i = 0; i < n; i++) {
    // xorshift32
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    out += alphabet[x % alphabet.length];
  }
  return out;
}

/** Builders for each provider format; prefixes are split so source scanners don't match this file. */
export const make = {
  awsKeyId: (s = 1) => "AK" + "IA" + fake(16, UPPER + "234567", s),
  awsSecret: (s = 2) => fake(18, ALNUM, s) + "/" + fake(10, ALNUM, s + 1) + "+" + fake(10, ALNUM, s + 2),
  github: (s = 3) => "gh" + "p_" + fake(36, ALNUM, s),
  githubPat: (s = 4) => "github" + "_pat_" + fake(22, ALNUM, s) + "_" + fake(59, ALNUM, s + 1),
  stripeLive: (s = 5) => "sk" + "_live_" + fake(24, ALNUM, s),
  stripeTest: (s = 6) => "sk" + "_test_" + fake(24, ALNUM, s),
  openai: (s = 7) => "sk" + "-proj-" + fake(48, ALNUM, s),
  anthropic: (s = 8) => "sk" + "-ant-api03-" + fake(90, ALNUM, s),
  google: (s = 9) => "AI" + "za" + fake(35, ALNUM, s),
  slack: (s = 10) => "xo" + "xb-" + fake(11, DIGITS, s) + "-" + fake(12, DIGITS, s + 1) + "-" + fake(24, ALNUM, s + 2),
  slackWebhook: (s = 11) => "https://hooks.slack" + ".com/services/T" + fake(9, UPPER, s) + "/B" + fake(9, UPPER, s + 1) + "/" + fake(24, ALNUM, s + 2),
  sendgrid: (s = 12) => "S" + "G." + fake(22, ALNUM, s) + "." + fake(43, ALNUM, s + 1),
  twilioKey: (s = 13) => "S" + "K" + fake(32, HEX, s),
  mailgun: (s = 14) => "ke" + "y-" + fake(32, HEX, s),
  npm: (s = 15) => "np" + "m_" + fake(36, ALNUM, s),
  pemBody: (s = 16) => Array.from({ length: 10 }, (_, i) => fake(64, ALNUM + "+/", s + i)).join("\n"),
  jwt: (payload: Record<string, unknown>, s = 17) =>
    Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url") + "." +
    Buffer.from(JSON.stringify(payload)).toString("base64url") + "." + fake(43, ALNUM + "-_", s),
};

export function pem(body: string, type = "RSA "): string {
  return `-----BEGIN ${type}PRIVATE` + ` KEY-----\n${body}\n-----END ${type}PRIVATE` + " KEY-----";
}

export function src(p: string, content: string, kind: SourceFile["kind"] = "code", inTestCode = false): SourceFile {
  return { path: p, abs: "/virtual/" + p, content, inTestCode, kind };
}

/** A fresh temp dir with the given files; returns its path and a cleanup function. */
export function tempTree(files: Record<string, string>): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "shipcheck-test-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
