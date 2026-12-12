/**
 * Applying patches to file text, and the pull request text built from untrusted input.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyPatchesToFile } from "../../src/server/github/apply";
import { buildBody, buildCommitMessage, escapeMarkdown, inlineCode, neutralizeMentions } from "../../src/server/github/markdown";
import { validateFixPrBody, type ValidPatch } from "../../src/server/github/validate";
import { makePatch, requestBody } from "./helpers";

const ZWJ = String.fromCharCode(0x200d);

function valid(...patches: ReturnType<typeof makePatch>[]): ValidPatch[] {
  const r = validateFixPrBody(requestBody({ patches }));
  if (!r.ok) throw new Error(r.message);
  return r.input.patches;
}

describe("apply: patches on the current file", () => {
  const file = ["a", "b", "c", "d", "e"].join("\n") + "\n";

  it("applies several patches bottom-up so earlier line numbers stay valid", () => {
    const ps = valid(
      makePatch({ findingId: "1", file: "f", startLine: 2, before: "b", after: "B1\nB2\nB3" }),
      makePatch({ findingId: "2", file: "f", startLine: 4, endLine: 5, before: "d\ne", after: "DE" }),
    );
    const r = applyPatchesToFile(file, "f", ps);
    assert.ok(r.ok);
    assert.equal(r.content, "a\nB1\nB2\nB3\nc\nDE\n");
  });

  it("handles a last line without a newline, deletions, and CRLF patches", () => {
    const r = applyPatchesToFile("x\ny", "f", valid(makePatch({ file: "f", startLine: 2, endLine: 2, before: "y\r\n", after: "z\r\n" })));
    assert.ok(r.ok);
    assert.equal(r.content, "x\nz");
    const del = applyPatchesToFile("x\nsecret\ny\n", "f", valid(makePatch({ file: "f", startLine: 2, before: "secret", after: "" })));
    assert.ok(del.ok);
    assert.equal(del.content, "x\ny\n");
  });

  it("keeps mixed line endings on untouched lines", () => {
    const r = applyPatchesToFile("a\r\nb\nc\r\nd\r\n", "f", valid(makePatch({ file: "f", startLine: 3, before: "c", after: "C1\nC2" })));
    assert.ok(r.ok);
    assert.equal(r.content, "a\r\nb\nC1\r\nC2\r\nd\r\n");
  });

  it("relocates moved code, refuses ambiguous or missing code, and refuses overlap after moving", () => {
    const moved = applyPatchesToFile("new\n" + file, "f", valid(makePatch({ file: "f", startLine: 2, before: "b", after: "B" })));
    assert.ok(moved.ok);
    assert.equal(moved.placements[0].startLine, 3);
    assert.equal(moved.placements[0].relocated, true);

    const amb = applyPatchesToFile("x\nb\nb\n", "f", valid(makePatch({ file: "f", startLine: 1, before: "b", after: "B" })));
    assert.ok(!amb.ok && /more than once/.test(amb.reason));

    const exactWins = applyPatchesToFile("b\nb\n", "f", valid(makePatch({ file: "f", startLine: 2, before: "b", after: "B" })));
    assert.ok(exactWins.ok);
    assert.equal(exactWins.content, "b\nB\n");

    const gone = applyPatchesToFile(file, "f", valid(makePatch({ file: "f", startLine: 2, before: "zzz", after: "B" })));
    assert.ok(!gone.ok);

    // Two non-overlapping patches whose code moved onto the same lines.
    const overlap = applyPatchesToFile("p\nq\n", "f", valid(
      makePatch({ findingId: "1", file: "f", startLine: 5, before: "p\nq", after: "x" }),
      makePatch({ findingId: "2", file: "f", startLine: 9, before: "q", after: "y" }),
    ));
    assert.ok(!overlap.ok && /same lines/.test(overlap.reason));
  });

  it("does not trim or fuzz-match whitespace", () => {
    const r = applyPatchesToFile("  b\n", "f", valid(makePatch({ file: "f", startLine: 1, before: "b", after: "B" })));
    assert.ok(!r.ok);
  });
});

describe("markdown: untrusted text cannot ping, link or inject", () => {
  it("breaks mentions, issue references and autolinks", () => {
    const s = neutralizeMentions("@octocat @org/team #12 GH-3 https://x.example www.x.example a@b");
    assert.ok(!/@[A-Za-z0-9]/.test(s));
    assert.ok(!/#\d/.test(s));
    assert.ok(!/GH-\d/i.test(s));
    assert.ok(!s.includes("://"));
    assert.ok(s.includes(`@${ZWJ}octocat`));
  });

  it("escapes HTML and Markdown in prose", () => {
    const s = escapeMarkdown('<img src=x onerror=alert(1)> [click](https://evil.example) **bold** `code` | $x$\n# heading');
    assert.ok(!s.includes("<img"));
    assert.ok(s.includes("&lt;img"));
    assert.ok(!/(^|[^\\])\[click/.test(s));
    assert.ok(!/(^|[^\\])\*\*/.test(s));
    assert.ok(!/(^|[^\\])`/.test(s));
    assert.ok(!s.includes("\n"));
  });

  it("keeps file names inside code spans they cannot close", () => {
    assert.equal(inlineCode("a`b"), "``a`b``");
    assert.equal(inlineCode("``x"), "``` ``x ```");
    assert.equal(inlineCode("a\nb"), "`a b`");
  });

  it("builds a body where every untrusted field is neutralised", () => {
    const patches = valid(
      makePatch({
        findingId: "x1",
        ruleId: "config.cors",
        file: "src/@admin/`evil`<b>.ts",
        summary: "Ping @octocat and see <script>alert(1)</script> [here](https://evil.example) #1",
        followUps: ["Tell @security-team", "Set KEY in your host"],
        verification: { parses: true, findingGone: true, newFindings: 0, verified: true, note: "<!-- hidden --> @someone" },
      }),
    );
    const body = buildBody({ patches, placements: new Map(), baseBranch: "main", headSha: "a".repeat(40) });
    assert.ok(!/@[A-Za-z0-9]/.test(body.replace(/`+[^`]*`+/g, "")), "no live mention outside code spans");
    assert.ok(!body.includes("<script>"));
    assert.ok(!body.includes("<!--"));
    assert.ok(!body.replace("``src/@admin/`evil`<b>.ts``", "").includes("<b>"), "raw HTML only inside the code span");
    assert.ok(body.includes("``src/@admin/`evil`<b>.ts``"));
    assert.ok(!/#\d/.test(body));
    assert.ok(!body.includes("hidden"), "the client's own verification note is not repeated");
    assert.ok(body.includes(`- [ ] Tell @${ZWJ}security\\-team`));
    assert.match(body, /Review each change and run your tests/);

    const msg = buildCommitMessage("Fix @octocat", patches, new Map());
    assert.ok(!/@[A-Za-z0-9]/.test(msg));
  });

  it("does not add a second rotate item when one exists, and caps the body size", () => {
    // Secret patches are refused by validation (and never generated); the rotate item is a
    // second line of defence in the body builder, so it is tested on a hand-built patch.
    assert.equal(validateFixPrBody(requestBody({ patches: [makePatch({ ruleId: "secret.hardcoded" })] })).ok, false);
    const secretPatch = { ...valid(makePatch())[0], ruleId: "secret.hardcoded" };
    const none = buildBody({ patches: [{ ...secretPatch, followUps: [] }], placements: new Map(), baseBranch: "main", headSha: "a".repeat(40) });
    assert.match(none, /- \[ \] Rotate the key/);
    const one = [{ ...secretPatch, followUps: ["Rotate the key now"] }];
    const b = buildBody({ patches: one, placements: new Map(), baseBranch: "main", headSha: "a".repeat(40) });
    assert.equal(b.match(/Rotate/g)?.length, 1);

    const many = valid(
      ...Array.from({ length: 50 }, (_, i) =>
        makePatch({ file: `f${i}.ts`, summary: "s".repeat(1000), followUps: Array.from({ length: 20 }, () => "f".repeat(500)) }),
      ),
    );
    const big = buildBody({ patches: many, placements: new Map(), baseBranch: "main", headSha: "a".repeat(40) });
    assert.ok(big.length <= 60_000, String(big.length));
    assert.match(big, /more fixes\. See the commit/);
  });
});
