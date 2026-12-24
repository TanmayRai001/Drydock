/**
 * Secret detection: provider-specific patterns (precision first), a guarded
 * generic high-entropy rule, committed .env files and client-exposed env vars.
 *
 * Invariant: a raw secret value never leaves this module inside a Finding.
 * Evidence and snippets are redacted, and `scrubFinding` re-checks every
 * finding before it is returned.
 */
import path from "node:path";
import { runGit } from "../fetch";
import { isEnvExample } from "../files";
import { MAX_FILE_BYTES, parseSource } from "./code/parse";
import type { Detector, Finding, ScanContext, Severity, SnippetLine, SourceFile } from "../types";
import { findingId, redact } from "../util";

// ---------------------------------------------------------------------------
// Matching primitives
// ---------------------------------------------------------------------------

export interface SecretMatch {
  /** Machine id of the pattern, e.g. "stripe-live". */
  provider: string;
  /** Human label, e.g. "Stripe live secret key". */
  label: string;
  /** The raw secret. Never put this in a Finding. */
  value: string;
  /** Single-line identity of the secret, used for dedupe and "still present?" checks. */
  fingerprint: string;
  /** Other raw values that must also be redacted (e.g. the paired AWS secret key). */
  related: string[];
  line: number;
  endLine: number;
  column: number;
  severity: Severity;
  confidence: "high" | "medium";
  kind: "provider" | "generic";
  /** Redacted, human-readable evidence. */
  evidence: string;
}

/** Shannon entropy in bits per character. */
export function shannon(s: string): number {
  if (!s) return 0;
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// AWS's documented example credentials; built by concatenation so no scanner flags this file.
const AWS_DOCUMENTED_EXAMPLES = new Set(["AKIAIOSFODNN7" + "EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCY" + "EXAMPLEKEY"]);

const PLACEHOLDER_RE = /(x{4,}|X{4,}|your[_-]?|<[^>]*>|change[_-]?me|example|dummy|sample|placeholder|fake|redacted|insert|replace[_-]?(me|with|this)|todo|lorem|test|\*{3,}|\.{3,}|\u2022|\$\{|\{\{|process\.env|import\.meta\.env|%s|\$\()/i;
const SEQUENCES = ["abcdefgh", "12345678", "01234567", "qwertyui", "asdfghjk"];

/** True for values that are obviously not a real secret. */
export function isPlaceholder(value: string): boolean {
  if (!value) return true;
  if (AWS_DOCUMENTED_EXAMPLES.has(value)) return true;
  if (PLACEHOLDER_RE.test(value)) return true;
  if (value.startsWith("$")) return true;
  const lower = value.toLowerCase();
  if (SEQUENCES.some((s) => lower.includes(s))) return true;
  // "AAAAAAAAAAAAAAAA" or "abababab..." — too few distinct characters to be random.
  if (value.length >= 12 && new Set(value).size < 6) return true;
  return false;
}

interface ProviderRule {
  provider: string;
  label: string;
  re: RegExp;
  severity: Severity;
  /** Capture group holding the secret (default 1). */
  group?: number;
  /** Text after this prefix is checked for placeholders (so "sk_test_" itself isn't one). */
  prefix?: RegExp;
  /** Extra validation. Return null to drop the match, or overrides. */
  check?: (value: string, m: RegExpExecArray, text: string) => null | Partial<Pick<SecretMatch, "severity" | "label" | "related" | "evidence" | "fingerprint">>;
}

const LOCAL_HOSTS = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\]|host\.docker\.internal|.*\.local|.*\.localhost|.*\.test|.*\.invalid|.*\.internal|(.*\.)?example\.(com|org|net)|(.*\.)?(your|my)[-_]?\w*)$/i;
const PLACEHOLDER_PASSWORDS = /^(password|passw0rd|pass|pwd|secret|changeme|root|admin|postgres|mysql|mongo|redis|user|username|test|example|guest|demo|dbpass|dbpassword|mypassword|yourpassword)$/i;

/** True when a database URL's password looks real and the host is not local/example. */
function realDbCredential(password: string, host: string): boolean {
  if (password.length < 4 || PLACEHOLDER_PASSWORDS.test(password) || isPlaceholder(password)) return false;
  if (/^[<\[{$*%:]/.test(password)) return false;
  // Single-label hosts ("db", "postgres") are docker-compose service names on a private network.
  if (!host.includes(".")) return false;
  return !LOCAL_HOSTS.test(host);
}

function decodeJwtPayload(seg: string): Record<string, unknown> | null {
  if (seg.length > 4096) return null;
  try {
    const json = Buffer.from(seg, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const AWS_WINDOW = 2000;
const AWS_SECRET_RE = /(?:^|[^A-Za-z0-9/+=])([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/g;

/** A 40-char AWS secret key within a few lines of an access key id. */
function nearbyAwsSecret(text: string, index: number): string | null {
  let start = index;
  let end = index;
  for (let i = 0; i < 5 && start > 0; i++) start = text.lastIndexOf("\n", start - 1);
  for (let i = 0; i < 6 && end !== -1 && end < text.length; i++) end = text.indexOf("\n", end + 1);
  // Never look further than a couple of thousand characters either way: on a file of very
  // long lines, an unbounded window made this quadratic (one window per key id, each the
  // whole line).
  start = Math.max(0, start, index - AWS_WINDOW);
  end = Math.min(end === -1 ? text.length : end, index + AWS_WINDOW);
  const win = text.slice(start, end);
  AWS_SECRET_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AWS_SECRET_RE.exec(win))) {
    const v = m[1];
    if (/[a-z]/.test(v) && /[A-Z]/.test(v) && /[0-9]/.test(v) && shannon(v) > 4 && !isPlaceholder(v)) return v;
  }
  return null;
}

/** Order matters: earlier rules win when two match the same value. */
const PROVIDER_RULES: ProviderRule[] = [
  {
    provider: "aws-access-key",
    label: "AWS access key ID",
    re: /\b((?:AKIA|ASIA)[A-Z0-9]{16})\b/g,
    severity: "high",
    prefix: /^(AKIA|ASIA)/,
    check: (value, m, text) => {
      const secret = nearbyAwsSecret(text, m.index);
      if (secret) return { severity: "critical", label: "AWS access key ID and secret key", related: [secret] };
      return value.startsWith("ASIA") ? { severity: "medium", label: "AWS temporary access key ID" } : {};
    },
  },
  {
    provider: "aws-secret-key",
    label: "AWS secret access key",
    re: /aws_?secret_?(?:access_?)?key["']?\s*[:=]\s*["'`]?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/gi,
    severity: "critical",
  },
  { provider: "github-token", label: "GitHub token", re: /\b(gh[pousr]_[A-Za-z0-9]{36,255})\b/g, severity: "critical", prefix: /^gh._/ },
  { provider: "github-pat", label: "GitHub fine-grained token", re: /\b(github_pat_[A-Za-z0-9_]{80,255})\b/g, severity: "critical", prefix: /^github_pat_/ },
  { provider: "stripe-live", label: "Stripe live secret key", re: /\b((?:sk|rk)_live_[A-Za-z0-9]{20,247})\b/g, severity: "critical", prefix: /^(sk|rk)_live_/ },
  { provider: "stripe-test", label: "Stripe test-mode key", re: /\b((?:sk|rk)_test_[A-Za-z0-9]{20,247})\b/g, severity: "low", prefix: /^(sk|rk)_test_/ },
  { provider: "stripe-webhook", label: "Stripe webhook signing secret", re: /\b(whsec_[A-Za-z0-9+/]{32,})/g, severity: "high", prefix: /^whsec_/ },
  { provider: "anthropic", label: "Anthropic API key", re: /\b(sk-ant-[A-Za-z0-9_-]{32,300})(?![A-Za-z0-9_-])/g, severity: "critical", prefix: /^sk-ant-(api\d\d-|admin\d\d-)?/ },
  { provider: "openai", label: "OpenAI API key", re: /\b(sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,300})(?![A-Za-z0-9_-])/g, severity: "critical", prefix: /^sk-[a-z]+-/ },
  { provider: "openai", label: "OpenAI API key", re: /\b(sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})\b/g, severity: "critical", prefix: /^sk-/ },
  { provider: "openai", label: "OpenAI API key", re: /\b(sk-[A-Za-z0-9]{48})\b/g, severity: "critical", prefix: /^sk-/ },
  {
    provider: "google-api-key",
    label: "Google API key",
    re: /\b(AIza[0-9A-Za-z_-]{35})(?![0-9A-Za-z_-])/g,
    severity: "high",
    prefix: /^AIza/,
    // Firebase web config keys are public by design (access is controlled by
    // security rules), so they are reported low with an explanatory label.
    check: (_v, _m, text) => (/firebaseapp\.com|authDomain|firebase/i.test(text) ? { severity: "low", label: "Google/Firebase web API key (public by design; make sure it is restricted)" } : {}),
  },
  { provider: "slack-token", label: "Slack token", re: /\b(xox[baprs]-[0-9]{6,}-[0-9A-Za-z-]{10,250})/g, severity: "critical", prefix: /^xox.-/ },
  {
    provider: "slack-webhook",
    label: "Slack incoming webhook URL",
    re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{6,12}\/B[A-Z0-9]{6,12}\/([A-Za-z0-9]{20,32})/g,
    severity: "high",
  },
  {
    provider: "private-key",
    label: "Private key",
    re: /-----BEGIN ((?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?)PRIVATE KEY( BLOCK)?-----([\s\S]{0,12000}?)-----END \1PRIVATE KEY\2?-----/g,
    severity: "critical",
    group: 3,
    check: (value, m) => {
      // Real key material: at least ~100 base64 characters between the markers.
      const b64 = value.replace(/\\n|\\r/g, "").match(/[A-Za-z0-9+/=]/g);
      if (!b64 || b64.length < 100 || /\.\.\.|<|your|example|xxxx/i.test(value)) return null;
      const type = m[1].trim();
      return {
        severity: type === "ENCRYPTED" ? "high" : "critical",
        label: type === "ENCRYPTED" ? "Encrypted private key" : type ? `${type} private key` : "Private key",
        evidence: `-----BEGIN ${m[1]}PRIVATE KEY${m[2] ?? ""}----- (${b64.length} characters of key material, redacted)`,
      };
    },
  },
  {
    provider: "supabase-service-role",
    label: "Supabase service_role key",
    // The lookbehind (instead of \b) stops the engine from retrying at every "eyJ" inside one
    // long base64url run, which made the old pattern quadratic (~60 s on a 512 KB file).
    re: /(?<![A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{16,})/g,
    severity: "critical",
    // Only service_role JWTs are secrets; anon keys are meant to ship to browsers.
    check: (_v, m) => {
      const payload = decodeJwtPayload(m[2]);
      return payload && payload.role === "service_role" ? { evidence: "JWT with role \"service_role\" (bypasses Row Level Security)" } : null;
    },
  },
  { provider: "sendgrid", label: "SendGrid API key", re: /\b(SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g, severity: "critical", prefix: /^SG\./ },
  { provider: "twilio-api-key", label: "Twilio API key SID", re: /\b(SK[0-9a-f]{32})\b/g, severity: "high", prefix: /^SK/ },
  {
    provider: "twilio-auth-token",
    label: "Twilio auth token",
    // Bounded name parts: the old `\w*?(auth|token|secret)\w*` backtracked cubically over one
    // long word ("twilioauthtwilioauth...": 8 KB took 0.6 s, 64 KB several minutes).
    re: /twilio\w{0,40}?(?:auth|token|secret)\w{0,40}["']?\s*[:=]\s*["'`]?([a-f0-9]{32})(?![A-Za-z0-9])/gi,
    severity: "critical",
  },
  { provider: "mailgun", label: "Mailgun API key", re: /\b(key-[0-9a-f]{32})\b/g, severity: "high", prefix: /^key-/ },
  {
    provider: "mailgun",
    label: "Mailgun API key",
    re: /\b([0-9a-f]{32}-[0-9a-f]{8}-[0-9a-f]{8})\b/g,
    severity: "critical",
    check: (_v, _m, text) => (/mailgun/i.test(text) ? {} : null),
  },
  { provider: "npm-token", label: "npm access token", re: /\b(npm_[A-Za-z0-9]{36})\b/g, severity: "critical", prefix: /^npm_/ },
  { provider: "npm-token", label: "npm registry auth token", re: /_authToken\s*=\s*([A-Za-z0-9_\-+/=.]{20,})/g, severity: "critical" },
  {
    provider: "database-url",
    label: "Database URL with password",
    re: /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver):\/\/)([^\s:\/@'"`<>]{1,128}):([^\s@'"`<>\/]{1,256})@([A-Za-z0-9.\-_]{1,253})/g,
    severity: "critical",
    group: 3,
    // Identity is user:password@host: a short password alone ("owasp") also matches unrelated text.
    check: (pw, m) => (realDbCredential(pw, m[4]) ? { evidence: `${m[1]}${m[2]}:${redact(pw)}@${m[4]}`, fingerprint: `${m[2]}:${pw}@${m[4]}` } : null),
  },
];

/** Precomputed line starts so offsets map to 1-based line numbers quickly. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** A single-line, unique-enough slice of a secret (multi-line PEM bodies need this). */
function fingerprintOf(value: string): string {
  if (!/[\r\n]|\\n/.test(value)) return value;
  const runs = value.match(/[A-Za-z0-9+/]{40,}/g);
  if (!runs || runs.length === 0) return value.split(/\r?\n|\\n/).sort((a, b) => b.length - a.length)[0];
  // The first lines of PEM bodies are near-identical between keys; the middle is not.
  return runs[Math.floor(runs.length / 2)].slice(0, 40);
}

// --- Generic high-entropy assignments -----------------------------------------

const SECRET_NAME = /(secret|token|api_?key|apikey|password|passwd|private|credential|access_?key|auth_?key)/i;
// Names that contain a secret-ish word but hold something else (URLs, field names, limits...).
const NOT_SECRET_NAME = /(url|uri|path|endpoint|field|label|name|header|type|regex|pattern|placeholder|message|msg|route|length|min|max|count|expir|ttl|timeout|prefix|suffix|file|dir|kind|mode|format|storage|cache|query|public|publishable|example|hint|description|selector|input|error|policy|validation|strength|confirm|reset|forgot|hash_?alg|address|tooltip|title|text|id$)/i;

// Quoted values: name = "v", name: 'v', "name": "v".
const QUOTED_ASSIGN = /["']?([A-Za-z_$][\w$.-]{0,80})["']?\s*(?::|=|:=)\s*(["'`])([^"'`\s]{20,512})\2/g;
// Unquoted env/yaml/toml values on their own line: NAME=v, name: v.
const BARE_ASSIGN = /^\s*(?:export\s+)?([A-Za-z_][\w.-]{0,80})\s*(?:=|:)\s*([^\s"'`#]{20,512})\s*(?:#.*)?$/;

function genericCandidate(name: string, value: string): boolean {
  if (!SECRET_NAME.test(name) || NOT_SECRET_NAME.test(name)) return false;
  if (isPlaceholder(value)) return false;
  // "@aws-sdk/x": "npm:other@1.2.3" is a dependency alias, not a credential.
  if (/^(npm|workspace|file|link|portal|patch):/.test(value)) return false;
  // Secrets are printable ASCII; translated UI strings are not.
  if (!/^[\x21-\x7e]+$/.test(value)) return false;
  // 0x + 40 hex is a public blockchain address, not a key.
  if (/^0x[0-9a-fA-F]{40}$/.test(value)) return false;
  if (/^(https?:|\/|\.\/|\.\.\/|[a-z]+:\/\/)/i.test(value)) return false;
  // Identifiers, dotted i18n keys and words are not secrets.
  if (/^[A-Za-z]+$/.test(value) || /^[A-Za-z]+([._:-][A-Za-z]+)+$/.test(value)) return false;
  if (/[(){}\[\]<>\\^|;,]/.test(value)) return false;
  return value.length >= 20 && shannon(value) >= 3.5;
}

/** Generic hits per file beyond this are dropped: past a handful, more rows add noise, not signal. */
const MAX_GENERIC_PER_FILE = 5;

export interface FindOptions {
  /** Run the generic high-entropy rule (only for code/env/config files). */
  generic?: boolean;
  /** Use line-oriented NAME=value parsing for the generic rule. */
  bareAssignments?: boolean;
  /** Generic hits kept per text (default MAX_GENERIC_PER_FILE). Redaction passes lift the cap. */
  maxGeneric?: number;
}

/** All secrets in `text`, one per distinct value (first occurrence wins). */
export function findSecrets(text: string, opts: FindOptions = {}): SecretMatch[] {
  const starts = lineStarts(text);
  const out: SecretMatch[] = [];
  const seen = new Set<string>();

  for (const rule of PROVIDER_RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(text))) {
      if (m[0].length === 0) rule.re.lastIndex++;
      const value = m[rule.group ?? 1];
      if (!value) continue;
      const body = rule.prefix ? value.replace(rule.prefix, "") : value;
      if (rule.provider !== "private-key" && rule.provider !== "database-url" && isPlaceholder(body)) continue;
      if (AWS_DOCUMENTED_EXAMPLES.has(value)) continue;
      const over = rule.check ? rule.check(value, m, text) : {};
      if (over === null) continue;
      const fingerprint = over.fingerprint ?? fingerprintOf(value);
      if (seen.has(fingerprint)) continue;
      const offset = m.index + Math.max(0, m[0].indexOf(value));
      const line = lineAt(starts, offset);
      const endLine = lineAt(starts, offset + value.length - 1);
      const evidence = over.evidence ?? redactAll(m[0].length <= 200 ? m[0] : value, [value, ...(over.related ?? [])]);
      seen.add(fingerprint);
      out.push({
        provider: rule.provider,
        label: over.label ?? rule.label,
        value,
        fingerprint,
        related: over.related ?? [],
        line,
        endLine,
        column: offset - starts[line - 1] + 1,
        severity: over.severity ?? rule.severity,
        confidence: "high",
        kind: "provider",
        evidence,
      });
    }
  }

  // A paired AWS secret is reported with its key id, not again on its own.
  const paired = new Set(out.flatMap((s) => s.related));
  const provider = out.filter((s) => !(s.provider === "aws-secret-key" && paired.has(s.value)));
  for (const s of out) {
    seen.add(s.value);
    for (const r of s.related) seen.add(r);
  }

  if (opts.generic) {
    const lines = text.split("\n");
    let generic = 0;
    const maxGeneric = opts.maxGeneric ?? MAX_GENERIC_PER_FILE;
    const consider = (name: string, value: string, lineNo: number, col: number) => {
      if (seen.has(value) || out.some((p) => [p.value, ...p.related].some((v) => value.includes(v) || v.includes(value)))) return;
      if (generic >= maxGeneric || !genericCandidate(name, value)) return;
      generic++;
      seen.add(value);
      // Algolia DocSearch: an apiKey beside appId and indexName is meant to be in the browser.
      const near = lines.slice(Math.max(0, lineNo - 5), lineNo + 4).join("\n");
      const searchKey = /^api_?key$/i.test(name) && /^[0-9a-f]{32}$/i.test(value) && /\bappId\b/.test(near) && /\bindexName\b/.test(near);
      provider.push({
        provider: "generic",
        label: searchKey ? "Algolia search key (public by design; make sure it is search-only)" : "Possible hardcoded secret",
        value,
        fingerprint: value,
        related: [],
        line: lineNo,
        endLine: lineNo,
        column: col,
        severity: searchKey ? "low" : "medium",
        confidence: "medium",
        kind: "generic",
        evidence: `${name} = "${redact(value)}" (random-looking, ${shannon(value).toFixed(1)} bits/char)`,
      });
    };
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].replace(/\r$/, "");
      if (raw.length > 4000) continue;
      QUOTED_ASSIGN.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = QUOTED_ASSIGN.exec(raw))) consider(m[1], m[3], i + 1, m.index + m[0].indexOf(m[3]) + 1);
      if (opts.bareAssignments) {
        const b = BARE_ASSIGN.exec(raw);
        if (b) consider(b[1], b[2], i + 1, raw.indexOf(b[2]) + 1);
      }
    }
  }
  return provider;
}

// ---------------------------------------------------------------------------
// Env files
// ---------------------------------------------------------------------------

export interface EnvEntry {
  name: string;
  value: string;
  line: number;
}

/** Parses KEY=value lines (with optional `export`, quotes and trailing comments). */
export function parseEnv(content: string): EnvEntry[] {
  const out: EnvEntry[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    let v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'" || q === "`") && v.lastIndexOf(q) > 0) v = v.slice(1, v.lastIndexOf(q));
    else v = v.replace(/\s+#.*$/, "");
    out.push({ name: m[1], value: v, line: i + 1 });
  }
  return out;
}

const CLIENT_PREFIX = /^(NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY)_/;
const CLIENT_SECRET_WORD = /(SECRET|PRIVATE|SERVICE_ROLE|PASSWORD|TOKEN)/;
// Tokens these services issue for browser use on purpose (Mapbox pk., PostHog phc_, CAPTCHA site keys...).
const KNOWN_PUBLIC_TOKENS = /(MAPBOX|POSTHOG|MIXPANEL|SEGMENT|AMPLITUDE|SENTRY|ALGOLIA_SEARCH|TURNSTILE|RECAPTCHA|HCAPTCHA|CSRF|PUBLISHABLE|ANON)/;

/** A browser-bundled env var whose name says it holds a server-only secret. */
export function isClientExposedSecretName(name: string): boolean {
  return CLIENT_PREFIX.test(name) && CLIENT_SECRET_WORD.test(name) && !KNOWN_PUBLIC_TOKENS.test(name);
}

const SENSITIVE_ENV_NAME = /(SECRET|TOKEN|PASSWORD|PASSWD|PWD|PRIVATE|API_?KEY|ACCESS_?KEY|AUTH|CREDENTIAL|DSN|SERVICE_ROLE|(^|_)KEY$|DATABASE_URL|DB_URL|MONGO|CONNECTION)/i;
const BORING_VALUE = /^(true|false|yes|no|on|off|null|none|nil|undefined|development|production|staging|test|local|debug|info|warn|error|\d+(\.\d+)?)$/i;

/** True when an env entry plausibly holds a real credential. */
export function isSensitiveEnvEntry(e: EnvEntry, providerValues: string[]): boolean {
  const v = e.value;
  if (!v || isPlaceholder(v) || BORING_VALUE.test(v)) return false;
  if (providerValues.some((p) => v.includes(p) || p.includes(v))) return true;
  if (CLIENT_PREFIX.test(e.name) && !isClientExposedSecretName(e.name)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
    // URLs only count when they embed a real password for a non-local host.
    const m = /^[a-z][a-z0-9+.-]*:\/\/([^\s:\/@]+):([^\s@\/]+)@([A-Za-z0-9.\-_]+)/i.exec(v);
    return !!m && realDbCredential(m[2], m[3]);
  }
  return SENSITIVE_ENV_NAME.test(e.name) && v.length >= 8;
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/** Line-sized pieces of a value: multi-line secrets (PEM bodies) span several lines. */
function fragments(value: string): string[] {
  return value.split(/\r?\n|\\n|\\r/).map((f) => f.trim()).filter((f) => f.length >= 6);
}

/** Redacts every value (and each line-fragment of multi-line values) inside `text`. */
export function redactAll(text: string, values: string[]): string {
  let out = text;
  for (const v of values) {
    if (!v) continue;
    out = out.split(v).join(redact(v));
    const frags = fragments(v);
    if (frags.length > 1) {
      // Mask continuation fragments completely: four leaked chars per line add up.
      frags.forEach((f, i) => {
        out = out.split(f).join(i === 0 ? redact(f) : "\u2022".repeat(16));
      });
    }
  }
  return out;
}

/** Masks the value part of KEY=value / key: value lines. */
export function maskEnvLine(text: string): string {
  return text.replace(/^(\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*[=:]\s*)(.+)$/, (_m, k: string, v: string) => {
    const t = v.trim();
    return t ? k + redact(t.replace(/^["'`]|["'`]$/g, "")) : k + v;
  });
}

export interface SnippetSpec {
  values: string[];
  /** Mask every assignment value (env files). */
  maskAssignments?: boolean;
}

/**
 * Snippet around [line, endLine], redacted *before* long lines are truncated
 * (truncating first could leave a partial secret that redactIn can't match).
 * `getLine` returns undefined for lines that don't exist (gaps in a diff).
 */
export function redactedSnippet(getLine: (n: number) => string | undefined, line: number, endLine: number, spec: SnippetSpec, context = 3): SnippetLine[] {
  const out: SnippetLine[] = [];
  for (let n = Math.max(1, line - context); n <= endLine + context; n++) {
    const raw = getLine(n);
    if (raw === undefined) continue;
    let text = redactAll(raw.replace(/\r$/, ""), spec.values);
    if (spec.maskAssignments) text = maskEnvLine(text);
    out.push({ n, text: text.length > 240 ? text.slice(0, 240) + " …" : text, hit: n >= line && n <= endLine });
  }
  return out;
}

/**
 * Last line of defence: if any fragment of a raw secret survived into the
 * finding, wipe the affected text. Mutates and returns the finding.
 */
export function scrubFinding(f: Finding, values: string[]): Finding {
  const frags = values.flatMap((v) => [v, ...fragments(v)]).filter((x) => x.length >= 8);
  const leaks = (s: string | undefined) => !!s && frags.some((x) => s.includes(x));
  if (leaks(f.title)) f.title = redactAll(f.title, values);
  if (leaks(f.evidence)) f.evidence = "[redacted]";
  for (const l of f.snippet) if (leaks(l.text)) l.text = "\u2022".repeat(Math.min(40, l.text.length));
  return f;
}

/**
 * Every raw secret value in a file that a redaction pass should hide: provider matches, their
 * related values, generic high-entropy assignments (no per-file cap) and sensitive .env values.
 */
export function secretValuesIn(content: string, kind: SourceFile["kind"]): string[] {
  const matches = findSecrets(content, { generic: true, bareAssignments: kind !== "code", maxGeneric: Number.POSITIVE_INFINITY });
  const values = matches.flatMap((m) => [m.value, ...m.related]);
  if (kind === "env") {
    const providerValues = matches.filter((m) => m.kind === "provider").map((m) => m.value);
    for (const e of parseEnv(content)) if (e.value.length >= 8 && isSensitiveEnvEntry(e, providerValues)) values.push(e.value);
  }
  return [...new Set(values)];
}

/**
 * Replaces `"lit"`, `'lit'` and `` `lit` `` with the quoted, redacted literal. Used for
 * hardcoded secrets found by the code rules (JWT/session secrets): only quoted occurrences
 * are masked, so a weak secret such as "secret" does not mangle every other word.
 */
export function redactQuoted(text: string, literals: Iterable<string>): string {
  let out = text;
  for (const lit of literals) {
    if (!lit) continue;
    for (const q of ['"', "'", "`"]) {
      const quoted = q + lit + q;
      if (out.includes(quoted)) out = out.split(quoted).join(q + redact(lit) + q);
    }
  }
  return out;
}

/** Redacts `values`, quoted `literals` and any secret pattern found in `text` itself. */
function scrubText(text: string, values: string[], literals: string[]): string {
  const own = findSecrets(text, { generic: true, maxGeneric: Number.POSITIVE_INFINITY }).flatMap((m) => [m.value, ...m.related]);
  const out = redactAll(text, own.length ? [...values, ...own] : values);
  return literals.length ? redactQuoted(out, literals) : out;
}

/**
 * Scan-wide last line of defence (D7). Detectors already redact what they report; this pass
 * re-redacts every text field of every finding against the secrets of the file it points at
 * and against any secret pattern inside the text itself, whichever detector produced it.
 * Mutates and returns the findings.
 */
export function scrubFindings(findings: Finding[], files: SourceFile[], literalsByFile: Map<string, string[]> = new Map()): Finding[] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const cache = new Map<string, string[]>();
  const valuesFor = (p: string): string[] => {
    let v = cache.get(p);
    if (!v) {
      const file = byPath.get(p);
      v = file ? secretValuesIn(file.content, file.kind) : [];
      cache.set(p, v);
    }
    return v;
  };
  for (const f of findings) {
    const values = valuesFor(f.file);
    const lits = literalsByFile.get(f.file) ?? [];
    f.title = scrubText(f.title, values, lits);
    if (f.evidence) f.evidence = scrubText(f.evidence, values, lits);
    for (const l of f.snippet) l.text = scrubText(l.text, values, lits);
    if (f.flow) {
      for (const s of f.flow) {
        s.label = scrubText(s.label, values, lits);
        s.code = scrubText(s.code, values, lits);
      }
    }
    if (f.commit) f.commit.message = scrubText(f.commit.message, values, lits);
    scrubFinding(f, values);
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Detector
// ---------------------------------------------------------------------------

function where(file: SourceFile): string {
  if (file.kind === "env") return isEnvExample(file.path) ? "in an example env file" : "in a committed env file";
  if (/\.(pem|key|p8)$|(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/.test(file.path)) return "in a committed key file";
  if (file.kind === "config") return "in a config file";
  return "in source code";
}

/** Converts a SecretMatch into a secret.hardcoded Finding (also used for history). */
export function hardcodedFinding(file: SourceFile, s: SecretMatch, allValues: string[]): Finding {
  const lines = file.content.split("\n");
  const f: Finding = {
    id: findingId("secret.hardcoded", file.path, s.line, `${s.provider}:${s.column}`),
    ruleId: "secret.hardcoded",
    severity: s.severity,
    title: `${s.label} ${where(file)}`,
    file: file.path,
    line: s.line,
    snippet: redactedSnippet((n) => lines[n - 1], s.line, s.endLine, { values: allValues, maskAssignments: file.kind === "env" }),
    evidence: s.evidence,
    inTestCode: file.inTestCode,
    confidence: s.confidence,
  };
  return scrubFinding(f, allValues);
}

/** Paths git tracks, so a local, gitignored .env is not reported as "committed". */
async function trackedPaths(ctx: ScanContext): Promise<Set<string> | null> {
  if (!ctx.hasGit) return null;
  try {
    const r = await runGit(["ls-files", "-z"], { cwd: ctx.root, timeoutMs: 20_000, maxBytes: 32 * 1024 * 1024 });
    if (r.code !== 0 || r.truncated) return null;
    return new Set(r.stdout.split("\0").filter(Boolean));
  } catch {
    return null;
  }
}

const CODE_ENV_REF = /\b(?:process\.env|import\.meta\.env)(?:\.([A-Z][A-Z0-9_]*)|\[\s*["'`]([A-Z][A-Z0-9_]*)["'`]\s*\])/g;

/**
 * Where a source file holds text, not code: comments, strings and the literal parts of templates.
 * A variable name mentioned there is not read by anything. A file that can't be parsed has none.
 */
function textRanges(file: SourceFile): [number, number][] {
  const ast = file.content.length <= MAX_FILE_BYTES ? parseSource(file.path, file.content) : null;
  if (!ast) return [];
  const out: [number, number][] = (ast.comments ?? []).map((c) => [c.start!, c.end!]);
  const stack: unknown[] = [ast.program];
  while (stack.length) {
    const node = stack.pop() as { type?: unknown; start?: number; end?: number } | null;
    if (!node || typeof node !== "object") continue;
    if (node.type === "StringLiteral" || node.type === "TemplateElement" || node.type === "JSXText") out.push([node.start!, node.end!]);
    else for (const child of Object.values(node)) if (child && typeof child === "object") stack.push(child);
  }
  return out;
}

function clientExposedFinding(file: SourceFile, name: string, line: number, values: string[]): Finding {
  const lines = file.content.split("\n");
  const f: Finding = {
    id: findingId("secret.client-exposed", file.path, line, name),
    ruleId: "secret.client-exposed",
    severity: "high",
    title: `${name} is a secret-looking variable that gets bundled into the browser`,
    file: file.path,
    line,
    snippet: redactedSnippet((n) => lines[n - 1], line, line, { values, maskAssignments: file.kind === "env" }),
    evidence: `${name.match(CLIENT_PREFIX)?.[0] ?? ""} prefix makes the value public`,
    inTestCode: file.inTestCode,
    confidence: "high",
  };
  return scrubFinding(f, values);
}

/** Findings for one file. Exported for tests. */
export function secretsForFile(file: SourceFile): Finding[] {
  const isEnv = file.kind === "env";
  const example = isEnv && isEnvExample(file.path);
  const matches = findSecrets(file.content, { generic: true, bareAssignments: file.kind !== "code" });
  const out: Finding[] = [];

  const entries = isEnv ? parseEnv(file.content) : [];
  // Mask every value in env snippets, so collect them all for redaction.
  const allValues = [...matches.flatMap((m) => [m.value, ...m.related]), ...entries.map((e) => e.value).filter((v) => v.length >= 6)];

  for (const s of matches) {
    // In a real .env, generic hits are folded into the single env-committed finding.
    if (isEnv && !example && s.kind === "generic") continue;
    out.push(hardcodedFinding(file, s, allValues));
  }

  if (isEnv) {
    const seen = new Set<string>();
    for (const e of entries) {
      if (isClientExposedSecretName(e.name) && !seen.has(e.name) && !/^(pk\.|phc_)/.test(e.value)) {
        seen.add(e.name);
        out.push(clientExposedFinding(file, e.name, e.line, allValues));
      }
    }
    if (!example) {
      // Firebase web keys are meant to be public, so they don't make an env file "real credentials".
      // (Redaction, in secretValuesIn, still masks them.)
      const providerValues = matches.filter((m) => m.kind === "provider" && !(m.provider === "google-api-key" && m.severity === "low")).map((m) => m.value);
      const sensitive = entries.filter((e) => isSensitiveEnvEntry(e, providerValues));
      if (sensitive.length > 0) {
        const names = sensitive.map((e) => e.name);
        const lines = file.content.split("\n");
        const first = sensitive[0].line;
        const f: Finding = {
          id: findingId("secret.env-committed", file.path, 0),
          ruleId: "secret.env-committed",
          severity: "high",
          title: `${path.posix.basename(file.path)} with real credentials is committed to the repository`,
          file: file.path,
          line: first,
          snippet: redactedSnippet((n) => lines[n - 1], first, first, { values: allValues, maskAssignments: true }),
          evidence: `Values set for ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`,
          inTestCode: file.inTestCode,
          confidence: "high",
        };
        out.push(scrubFinding(f, allValues));
      }
    }
  } else if (file.kind === "code") {
    const starts = lineStarts(file.content);
    const seen = new Set<string>();
    CODE_ENV_REF.lastIndex = 0;
    let m: RegExpExecArray | null;
    let text: [number, number][] | null = null;
    while ((m = CODE_ENV_REF.exec(file.content))) {
      const name = m[1] ?? m[2];
      if (!name || seen.has(name) || !isClientExposedSecretName(name)) continue;
      const at = m.index;
      text ??= textRanges(file);
      if (text.some(([from, to]) => at >= from && at < to)) continue;
      seen.add(name);
      out.push(clientExposedFinding(file, name, lineAt(starts, m.index), allValues));
    }
  }
  return out;
}

export const detectSecrets: Detector = async (ctx) => {
  const tracked = await trackedPaths(ctx);
  const out: Finding[] = [];
  for (const [i, file] of ctx.files.entries()) {
    // Matching is synchronous: give timers, aborts and other requests a turn now and then.
    if (i % 50 === 49) await new Promise<void>((resolve) => setImmediate(resolve));
    // An untracked env file in a local checkout is where secrets belong, not a leak.
    if (tracked && file.kind === "env" && !tracked.has(file.path)) continue;
    out.push(...secretsForFile(file));
  }
  return out;
};
