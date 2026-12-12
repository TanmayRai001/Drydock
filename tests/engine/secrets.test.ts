import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findSecrets, isClientExposedSecretName, isPlaceholder, secretsForFile, shannon } from "../../src/engine/detectors/secrets";
import { make, pem, src } from "./helpers";

const one = (text: string) => findSecrets(text, { generic: true });

describe("provider secret rules: positives", () => {
  const cases: [string, string, string, string][] = [
    // [name, text, provider, severity]
    ["aws key id alone", `const id = "${make.awsKeyId()}";`, "aws-access-key", "high"],
    ["aws key id + secret", `id = "${make.awsKeyId()}"\nsecret = "${make.awsSecret()}"`, "aws-access-key", "critical"],
    ["aws secret by name", `aws_secret_access_key = ${make.awsSecret()}`, "aws-secret-key", "critical"],
    ["github classic", `t = "${make.github()}"`, "github-token", "critical"],
    ["github fine-grained", `t = "${make.githubPat()}"`, "github-pat", "critical"],
    ["stripe live", `stripe("${make.stripeLive()}")`, "stripe-live", "critical"],
    ["stripe test", `stripe("${make.stripeTest()}")`, "stripe-test", "low"],
    ["openai", `new OpenAI({ apiKey: "${make.openai()}" })`, "openai", "critical"],
    ["anthropic", `const k = '${make.anthropic()}'`, "anthropic", "critical"],
    ["google", `const k = "${make.google()}"`, "google-api-key", "high"],
    ["slack token", `token: "${make.slack()}"`, "slack-token", "critical"],
    ["slack webhook", `fetch("${make.slackWebhook()}")`, "slack-webhook", "high"],
    ["pem", pem(make.pemBody()), "private-key", "critical"],
    ["supabase service role", `createClient(url, "${make.jwt({ iss: "supabase", role: "service_role" })}")`, "supabase-service-role", "critical"],
    ["sendgrid", `sg.setApiKey("${make.sendgrid()}")`, "sendgrid", "critical"],
    ["twilio api key", `const k = "${make.twilioKey()}"`, "twilio-api-key", "high"],
    ["twilio auth token", `TWILIO_AUTH_TOKEN=${"9fa1c3e5" + "b7d9f1a3c5e7b9d1f3a5c7e9"}`, "twilio-auth-token", "critical"],
    ["mailgun", `apiKey: "${make.mailgun()}"`, "mailgun", "high"],
    ["npm token", `"${make.npm()}"`, "npm-token", "critical"],
    ["npmrc", `//registry.npmjs.org/:_authToken=${"Zx9" + "q7Lm2Kp4Rt6Vb8NcWq3"}`, "npm-token", "critical"],
    ["db url", `const db = "mongodb+srv://app:${"Qw7" + "zLp2xRt9"}@cluster0.ab1cd.mongodb.net/prod"`, "database-url", "critical"],
  ];
  for (const [name, text, provider, severity] of cases) {
    it(name, () => {
      const r = one(text);
      assert.equal(r.length, 1, `${name}: ${JSON.stringify(r.map((m) => m.provider))}`);
      assert.equal(r[0].provider, provider);
      assert.equal(r[0].severity, severity);
      assert.ok(!r[0].evidence.includes(r[0].value));
    });
  }

  it("google key in a Firebase config is low severity", () => {
    const r = one(`const firebaseConfig = { apiKey: "${make.google()}", authDomain: "x.firebaseapp.com" };`);
    assert.equal(r.length, 1);
    assert.equal(r[0].severity, "low");
  });

  it("generic: high-entropy literal assigned to a secret-looking name", () => {
    const v = "k9Fq2" + "LmZx8Rt4Vb7Np3Wc";
    const r = one(`const JWT_SECRET = "${v}";`);
    assert.equal(r.length, 1);
    assert.equal(r[0].kind, "generic");
    assert.equal(r[0].confidence, "medium");
    assert.equal(r[0].severity, "medium");
  });
});

describe("secret rules: negatives", () => {
  const negatives: [string, string][] = [
    ["aws documented example", `aws_access_key_id = ${"AKIAIOSFODNN7" + "EXAMPLE"}`],
    ["aws placeholder", `"AKIA${"X".repeat(16)}"`],
    ["stripe placeholder", `"sk_live_${"x".repeat(24)}"`],
    ["stripe your_", `"sk_live_your_key_goes_here_1234"`],
    ["openai placeholder", `apiKey: "sk-proj-<your-key-here>"`],
    ["github low diversity", `"ghp_${"ab".repeat(18)}"`],
    ["supabase anon key", `createClient(url, "${make.jwt({ role: "anon" })}")`],
    ["pem placeholder", pem("...your key here...")],
    ["db localhost", `postgres://postgres:${"S3cr" + "etPw9"}@localhost:5432/app`],
    ["db docker service", `postgres://app:${"S3cr" + "etPw9"}@db:5432/app`],
    ["db placeholder password", `postgres://user:password@db.example.com/app`],
    ["db env interpolation", "postgres://${DB_USER}:${DB_PASS}@prod.db.com/app"],
    ["process.env ref", `const apiKey = process.env.OPENAI_API_KEY;`],
    ["template", "const token = `${prefix}_${suffix}_abcdefghijklmnop`;"],
    ["generic low entropy", `const password = "aaaaaaaaaaaaaaaaaaaaaaaa";`],
    ["generic changeme", `const SECRET = "changeme-changeme-changeme";`],
    ["generic dummy", `const apiKey = "dummy_key_for_local_dev_01";`],
    ["generic not-a-secret name", `const tokenUrl = "Zx9q7Lm2Kp4Rt6Vb8NcQw3";`],
    ["generic url value", `const apiKeyHelp = "https://example.org/docs/api-keys";`],
    ["generic i18n key", `password: "auth.errors.passwordTooShort"`],
    ["generic short", `const secret = "abc123XYZ";`],
    ["generic translated UI string", `"PASSWORD_HINT": "${"\u8bf7\u8f93\u5165".repeat(6)}"`],
    ["generic blockchain address", `const tokenAddress = "0x${"36f1a9c2e4b7d8".repeat(3).slice(0, 40)}";`],
    ["hex sha isn't an aws secret", `id = "${make.awsKeyId()}"\nsha = "${"0123abcd".repeat(5)}"`],
  ];
  for (const [name, text] of negatives) {
    it(name, () => {
      const r = one(text).filter((m) => name !== "hex sha isn't an aws secret" || m.severity === "critical");
      assert.equal(r.length, 0, `${name}: ${JSON.stringify(r.map((m) => m.provider))}`);
    });
  }

  it("isPlaceholder basics", () => {
    for (const p of ["your_api_key", "<token>", "changeme", "xxxxxxxx", "${TOKEN}", "example-key", "test1234test", "••••"]) assert.ok(isPlaceholder(p), p);
    assert.ok(!isPlaceholder("k9Fq2LmZx8Rt4Vb7Np3Wc"));
  });

  it("shannon entropy", () => {
    assert.equal(shannon("aaaa"), 0);
    assert.equal(shannon("abcd"), 2);
  });
});

describe("one finding per file and value", () => {
  it("caps generic hits per file", () => {
    const lines = Array.from({ length: 9 }, (_, i) => `const secret${i} = "${"Zq8vT2kLp9Wm" + i + "xR4bN7Qe"}";`).join("\n");
    assert.equal(findSecrets(lines, { generic: true }).length, 5);
  });

  it("dedupes repeated values", () => {
    const k = make.stripeLive();
    const f = secretsForFile(src("src/pay.ts", `a("${k}");\nb("${k}");\nc("${make.stripeLive(99)}");`));
    assert.equal(f.filter((x) => x.ruleId === "secret.hardcoded").length, 2);
    assert.equal(f[0].line, 1);
  });
});

describe("env files", () => {
  it("flags a committed .env with real credentials (names only in evidence)", () => {
    const pw = "Zq8" + "vT2kLp9Wm";
    const f = secretsForFile(src(".env", `NODE_ENV=production\nPORT=3000\nDB_PASSWORD=${pw}\nSTRIPE_SECRET_KEY=${make.stripeLive()}\n`, "env"));
    const env = f.find((x) => x.ruleId === "secret.env-committed");
    assert.ok(env);
    assert.equal(env.severity, "high");
    assert.match(env.evidence ?? "", /DB_PASSWORD/);
    assert.ok(f.some((x) => x.ruleId === "secret.hardcoded" && x.severity === "critical"));
    assert.ok(!JSON.stringify(f).includes(pw));
  });

  it("does not flag a .env holding only non-secret settings", () => {
    const f = secretsForFile(src(".env", `NODE_ENV=development\nPORT=3000\nNEXT_PUBLIC_SITE_URL=https://example.org\nDATABASE_URL=postgres://postgres:postgres@localhost:5432/app\n`, "env"));
    assert.equal(f.length, 0);
  });

  it("does not report env-committed for .env.example placeholders", () => {
    const f = secretsForFile(src(".env.example", `OPENAI_API_KEY=your_key_here\nDB_PASSWORD=\nJWT_SECRET=changeme\n`, "env"));
    assert.equal(f.length, 0);
  });

  it("still reports a real provider key pasted into .env.example", () => {
    const f = secretsForFile(src(".env.example", `OPENAI_API_KEY=${make.openai()}\n`, "env"));
    assert.equal(f.length, 1);
    assert.equal(f[0].ruleId, "secret.hardcoded");
    assert.equal(f[0].severity, "critical");
  });
});

describe("client-exposed secrets", () => {
  it("name heuristics", () => {
    for (const n of ["NEXT_PUBLIC_STRIPE_SECRET_KEY", "VITE_SUPABASE_SERVICE_ROLE_KEY", "REACT_APP_ADMIN_PASSWORD", "EXPO_PUBLIC_GITHUB_TOKEN", "NEXT_PUBLIC_PRIVATE_KEY"]) assert.ok(isClientExposedSecretName(n), n);
    for (const n of ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "STRIPE_SECRET_KEY", "NEXT_PUBLIC_MAPBOX_TOKEN", "VITE_API_URL"]) assert.ok(!isClientExposedSecretName(n), n);
  });

  it("flags public-prefixed secrets in env files, even examples", () => {
    const f = secretsForFile(src(".env.example", "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY=\nNEXT_PUBLIC_SUPABASE_ANON_KEY=\n", "env"));
    assert.equal(f.length, 1);
    assert.equal(f[0].ruleId, "secret.client-exposed");
    assert.equal(f[0].line, 1);
  });

  it("flags references in code once per variable", () => {
    const code = `const s = process.env.NEXT_PUBLIC_STRIPE_SECRET;\nconst t = import.meta.env.VITE_ADMIN_TOKEN;\nconst again = process.env.NEXT_PUBLIC_STRIPE_SECRET;\nconst ok = process.env.NEXT_PUBLIC_API_URL;`;
    const f = secretsForFile(src("app/page.tsx", code));
    assert.deepEqual(f.map((x) => [x.ruleId, x.line]), [["secret.client-exposed", 1], ["secret.client-exposed", 2]]);
  });
});
