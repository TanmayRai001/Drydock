/** Review 3: precision fixes found by scanning real repositories. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeCode } from "../../src/engine/detectors/code";
import { src } from "../engine/helpers";

const rule = (ruleId: string, code: string) => analyzeCode([src("src/app.js", code)]).findings.filter((f) => f.ruleId === ruleId);

test("path.traversal: res.download with a root option is the safe idiom (expressjs/express examples/downloads)", () => {
  const code = `
const FILES_DIR = path.join(__dirname, "files");
app.get("/files/:file(*)", function (req, res, next) {
  res.download(req.params.file, { root: FILES_DIR }, function (err) { if (err) next(err); });
});
app.get("/named/:file", (req, res) => res.download(req.params.file, "report.pdf", { root: FILES_DIR }));`;
  assert.equal(rule("path.traversal", code).length, 0);
  // Without root it is still reported.
  assert.equal(rule("path.traversal", `app.get("/f", (req, res) => res.download("./files/" + req.params.file));`).length, 1);
});

test("xss.reflected: an object or array literal is sent as JSON (fastify/fastify integration/server.js)", () => {
  const code = `
fastify.post("/post/:id", async function (request, reply) {
  const { id } = request.params;
  reply.code(201).send({ data: \`\${id}\` });
});
app.get("/a", (req, res) => res.send([req.query.a, "<b>" + req.query.b + "</b>"]));
app.get("/c", (req, res) => { ctx.body = { q: req.query.q }; });`;
  assert.equal(rule("xss.reflected", code).length, 0);
  // A string built from the same value is still HTML.
  assert.equal(rule("xss.reflected", `app.get("/b", (req, res) => res.send(\`<p>\${req.query.b}</p>\`));`).length, 1);
});
