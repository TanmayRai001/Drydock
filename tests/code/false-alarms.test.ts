/** False alarms found by scanning 28 ordinary projects. Each pairs the quiet case with one that must still report. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { secretsForFile } from "../../src/engine/detectors/secrets";
import { ALNUM, fake } from "../engine/helpers";
import { scanRule } from "./helpers";

const route = (check: string, guard = "if (!validationResult(req).isEmpty()) return res.status(400).end();") => `
const { check, validationResult } = require("express-validator");
router.post("/login", [${check}], async (req, res) => {
  ${guard}
  const { email } = req.body;
  const user = await User.findOne({ email });
  res.json(user);
});`;

test("nosql: a field that passed a format check is quiet", () => {
  assert.equal(scanRule("inject.nosql", route('check("email", "bad").isEmail()')).length, 0);
});

test("nosql: still reported when the check can't stop an object, is for another field, or is ignored", () => {
  assert.equal(scanRule("inject.nosql", route('check("email").exists()')).length, 1);
  assert.equal(scanRule("inject.nosql", route('check("name").isEmail()')).length, 1);
  assert.equal(scanRule("inject.nosql", route('check("email").isEmail()', "")).length, 1);
});

const lookup = (value: string) => `
app.post("/a", async (req, res) => {
  const id = ${value};
  res.json(await User.findOne({ credential: id }));
});`;

test("nosql: a Buffer can't be an operator object, parsed text can", () => {
  assert.equal(scanRule("inject.nosql", lookup('Buffer.from(req.body.id, "base64url")')).length, 0);
  assert.equal(scanRule("inject.nosql", lookup("JSON.parse(Buffer.from(req.body.id).toString())")).length, 1);
});

test("code: compiling an installed dependency is quiet, compiling another file is not", () => {
  const code = (p: string) => `const vm = require("vm"); const fs = require("fs");
export const make = (name) => new vm.Script(fs.readFileSync(${p}, "utf8"));`;
  assert.equal(scanRule("inject.code", code('require.resolve("jsonata")')).length, 0);
  assert.equal(scanRule("inject.code", code("name")).length, 1);
});

test("command: developer scripts are quiet unless request data reaches them", () => {
  const cli = `const { execSync } = require("child_process"); const v = process.argv[2]; execSync(\`git log \${v}\`);`;
  for (const path of [".hygen/add/index.js", "remix.init/index.js", "extra/release.js"]) assert.equal(scanRule("inject.command", cli, path).length, 0, path);
  assert.equal(scanRule("inject.command", cli, "src/release.js").length, 1);
  const web = `const { exec } = require("child_process"); app.get("/", (req, res) => exec("ping " + req.query.host));`;
  assert.equal(scanRule("inject.command", web, "extra/server.js").length, 1);
});

test("html: an element's markup or highlighter output is low, other state stays medium", () => {
  const copy = scanRule("xss.dangerous-html", "function f(node, svg) { node.innerHTML = svg.outerHTML; }");
  assert.deepEqual(copy.map((f) => f.severity), ["low"]);
  const view = (lib: string) => `
import { codeToHtml } from "${lib}";
export function Code({ load }) {
  const [html, setHtml] = useState("");
  useEffect(() => { load().then(setHtml); }, [load]);
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}`;
  assert.deepEqual(scanRule("xss.dangerous-html", view("shiki"), "src/Code.tsx").map((f) => f.severity), ["low"]);
  assert.deepEqual(scanRule("xss.dangerous-html", view("./fetch"), "src/Code.tsx").map((f) => f.severity), ["medium"]);
});

const scanFile = (path: string, content: string, kind: "code" | "config" | "env" = "code") =>
  secretsForFile({ path, abs: `/virtual/${path}`, content, inTestCode: false, kind });
// Built at run time so this file holds no key-shaped literal.
const hex = "4b07".concat("9f2c1ad83e65b0").repeat(2).slice(0, 32);
const googleKey = "AI" + "za" + fake(35, ALNUM, 7);

test("secrets: a dependency alias is not a secret", () => {
  const pkg = `{ "overrides": { "@aws-sdk/credential-providers": "npm:@aws-sdk/credential-providers@3.980.0" } }`;
  assert.equal(scanFile("package.json", pkg, "config").length, 0);
});

test("secrets: an Algolia search key is low, the same value elsewhere is not", () => {
  const algolia = `export const search = {\n  appId: "8FEAOD28DI",\n  apiKey: "${hex}",\n  indexName: "docs",\n};\n`;
  assert.deepEqual(scanFile("src/config.ts", algolia).map((f) => f.severity), ["low"]);
  assert.deepEqual(scanFile("src/config.ts", `export const c = {\n  apiKey: "${hex}",\n};\n`).map((f) => f.severity), ["medium"]);
});

test("secrets: a public Firebase key alone doesn't make an env file 'real credentials'", () => {
  const env = `VITE_FIREBASE_CONFIG={"apiKey":"${googleKey}","authDomain":"x.firebaseapp.com"}\n`;
  const found = scanFile(".env.production", env, "env");
  assert.deepEqual(found.map((f) => [f.ruleId, f.severity]), [["secret.hardcoded", "low"]]);
  const withReal = scanFile(".env.production", `${env}SESSION_SECRET=q8Zr2LmV9xKd4TnB7wYs\n`, "env");
  assert.ok(withReal.some((f) => f.ruleId === "secret.env-committed"));
});

test("secrets: a browser-exposed name in a comment or string is not a use of it", () => {
  const name = "process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY";
  const exposed = (code: string) => scanFile("src/a.ts", code).filter((f) => f.ruleId === "secret.client-exposed");
  assert.equal(exposed(`/**\n * ${name}\n */\nexport const a = 1; // ${name}\n`).length, 0);
  assert.equal(exposed(`export const doc = "${name}";\nexport const t = \`set ${name}\`;\n`).length, 0);
  // A real use is still found, on its own line, even after a mention, and inside a template expression.
  assert.deepEqual(exposed(`// ${name}\nconst k = ${name};\n`).map((f) => f.line), [2]);
  assert.equal(exposed(`const h = \`Bearer \${${name}}\`;\n`).length, 1);
  assert.equal(exposed(`const = ; ${name}`).length, 1);
});
