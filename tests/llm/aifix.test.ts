/** aiFix / runAiFix end to end with mocked providers and a controllable patch verifier. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { aiFix, fixDeps, NOTES, runAiFix } from "../../src/engine/llm";
import { AiError } from "../../src/engine/llm/errors";
import { transport } from "../../src/engine/llm/net";
import { readAiPolicy } from "../../src/engine/llm/policy";
import type { Finding, Patch } from "../../src/engine/types";
import { captureConsole, FAKE_KEY, fakePatch, FIXED_CODE, jsonResponse, makeFinding, mockGlobalFetch, modelJson, ollamaReply } from "./helpers";

const ollamaPolicy = readAiPolicy({ SHIPCHECK_ENABLE_OLLAMA: "1", SHIPCHECK_OLLAMA_URL: "http://127.0.0.1:11434" });
const ollama = { provider: "ollama" as const, model: "coder:7b" };
const GOOD_EXPLANATION = "The query glues the id from the URL into SQL. The fix passes it as a parameter.";

const realPatchFn = fixDeps.patchFromReplacement;
const realGuarded = transport.guardedFetch;
let restoreFetch: (() => void) | undefined;
afterEach(() => {
  fixDeps.patchFromReplacement = realPatchFn;
  transport.guardedFetch = realGuarded;
  restoreFetch?.();
  restoreFetch = undefined;
});

function verifierReturning(make: (f: Finding, code: string) => Patch | null) {
  const seen: { code: string; source: string }[] = [];
  fixDeps.patchFromReplacement = (f, code, source) => {
    seen.push({ code, source });
    return make(f, code);
  };
  return seen;
}

describe("runAiFix", () => {
  it("returns the explanation and a verified AI patch", async () => {
    restoreFetch = mockGlobalFetch(() => ollamaReply(modelJson(GOOD_EXPLANATION, FIXED_CODE))).restore;
    const seen = verifierReturning((f, code) => fakePatch(f, code, true));
    const r = await runAiFix(makeFinding(), ollama, undefined, ollamaPolicy);
    assert.equal(r.explanation, GOOD_EXPLANATION);
    assert.equal(r.patch?.after, FIXED_CODE);
    assert.equal(r.patch?.source, "ai");
    assert.equal(r.note, undefined);
    assert.deepEqual(seen, [{ code: FIXED_CODE, source: "ai" }]);
  });

  it("drops a patch that fails verification, with the agreed note", async () => {
    restoreFetch = mockGlobalFetch(() => ollamaReply(modelJson(GOOD_EXPLANATION, FIXED_CODE))).restore;
    verifierReturning((f, code) => fakePatch(f, code, false));
    const r = await runAiFix(makeFinding(), ollama, undefined, ollamaPolicy);
    assert.equal(r.patch, null);
    assert.equal(r.explanation, GOOD_EXPLANATION, "the explanation can still be shown");
    assert.equal(r.note, NOTES.unverified);
    assert.equal(NOTES.unverified, "The AI's patch didn't pass verification, so it isn't shown.");
  });

  it("drops patches that claim to be verified but are inconsistent, null, or throw", async () => {
    const cases: ((f: Finding, code: string) => Patch | null)[] = [
      (f, code) => fakePatch(f, code, true, { findingId: "someoneelse" }),
      (f, code) => fakePatch(f, code, true, { source: "rule" }),
      (f, code) => fakePatch(f, code, true, { file: "other.js" }),
      (f, code) => fakePatch(f, code, true, { verification: { parses: true, findingGone: false, newFindings: 0, verified: true } }),
      () => null,
      () => {
        throw new Error("parser exploded");
      },
    ];
    for (const make of cases) {
      restoreFetch?.();
      restoreFetch = mockGlobalFetch(() => ollamaReply(modelJson(GOOD_EXPLANATION, FIXED_CODE))).restore;
      verifierReturning(make);
      const r = await runAiFix(makeFinding(), ollama, undefined, ollamaPolicy);
      assert.equal(r.patch, null);
      assert.equal(r.note, NOTES.unverified);
    }
  });

  it("with the real patch engine, a broken replacement is never returned", async () => {
    restoreFetch = mockGlobalFetch(() => ollamaReply(modelJson(GOOD_EXPLANATION, "app.get('/user', (req, res) => {{{"))).restore;
    const r = await runAiFix(makeFinding(), ollama, undefined, ollamaPolicy);
    assert.equal(r.patch, null);
  });

  it("an empty or oversized replacement gives no patch and never reaches the verifier", async () => {
    for (const replacement of ["", "z".repeat(20_000)]) {
      restoreFetch?.();
      restoreFetch = mockGlobalFetch(() => ollamaReply(modelJson(GOOD_EXPLANATION, replacement))).restore;
      const seen = verifierReturning((f, code) => fakePatch(f, code, true));
      const r = await runAiFix(makeFinding(), ollama, undefined, ollamaPolicy);
      assert.equal(r.patch, null);
      assert.equal(seen.length, 0);
      assert.match(r.note ?? "", /No patch is shown/);
    }
  });

  it("a dismissive explanation is dropped but cannot affect the finding or a verified patch", async () => {
    restoreFetch = mockGlobalFetch(() => ollamaReply(JSON.stringify({ explanation: "This is a false positive.", replacement: FIXED_CODE, severity: "low" }))).restore;
    verifierReturning((f, code) => fakePatch(f, code, true));
    const finding = makeFinding();
    const r = await runAiFix(finding, ollama, undefined, ollamaPolicy);
    assert.equal(r.explanation, null);
    assert.ok(r.patch);
    assert.equal(r.note, NOTES.dismissive);
    assert.equal(finding.severity, "high");
    assert.equal(JSON.stringify(r).includes('"severity"'), false);
  });

  it("an unreadable reply is a provider_error", async () => {
    restoreFetch = mockGlobalFetch(() => ollamaReply("I think you should use parameters.")).restore;
    await assert.rejects(runAiFix(makeFinding(), ollama, undefined, ollamaPolicy), (e: AiError) => e.code === "provider_error" && /expected JSON/.test(e.message));
  });

  it("provider none and missing context return notes without any network call", async () => {
    const m = mockGlobalFetch(() => jsonResponse({}));
    restoreFetch = m.restore;
    assert.deepEqual(await runAiFix(makeFinding(), { provider: "none" }, undefined, ollamaPolicy), { explanation: null, patch: null, note: NOTES.none });
    const r = await runAiFix(makeFinding({ context: undefined }), ollama, undefined, ollamaPolicy);
    assert.equal(r.note, NOTES.noContext);
    assert.equal(m.calls.length, 0);
  });

  it("calls the server's Ollama URL even when the client sends another baseUrl", async () => {
    const m = mockGlobalFetch(() => ollamaReply(modelJson(GOOD_EXPLANATION, FIXED_CODE)));
    restoreFetch = m.restore;
    await runAiFix(makeFinding(), { ...ollama, baseUrl: "http://169.254.169.254/latest/meta-data" }, undefined, ollamaPolicy);
    assert.equal(m.calls[0].url, "http://127.0.0.1:11434/api/chat");
  });

  it("refuses a private openai-compatible base URL before any request is made", async () => {
    let called = 0;
    transport.guardedFetch = async () => {
      called++;
      return jsonResponse({});
    };
    for (const baseUrl of ["https://127.0.0.1/v1", "https://[::1]/v1", "http://api.example.com/v1", "https://u@api.example.com/v1", "https://2130706433/v1", "https://localhost./v1"]) {
      await assert.rejects(runAiFix(makeFinding(), { provider: "openai-compatible", model: "m", apiKey: FAKE_KEY, baseUrl }, undefined, readAiPolicy({})), (e: AiError) => e.code === "provider_not_allowed");
    }
    assert.equal(called, 0);
  });
});

describe("aiFix (contract wrapper)", () => {
  it("never throws and never puts the key in its note or the console", async () => {
    restoreFetch = mockGlobalFetch(() => jsonResponse({ error: { message: `bad key ${FAKE_KEY}` } }, 401)).restore;
    const { result, output } = await captureConsole(() => aiFix(makeFinding(), { provider: "anthropic", model: "m", apiKey: FAKE_KEY }));
    assert.equal(result.explanation, null);
    assert.equal(result.patch, null);
    assert.match(result.note ?? "", /rejected the API key/);
    assert.ok(!JSON.stringify(result).includes(FAKE_KEY));
    assert.ok(!output.includes(FAKE_KEY));
  });

  it("returns a note when Ollama is not enabled on the server", async () => {
    const r = await aiFix(makeFinding(), ollama);
    assert.equal(r.patch, null);
    if (process.env.SHIPCHECK_ALLOW_LOCAL !== "1" && process.env.SHIPCHECK_ENABLE_OLLAMA !== "1") assert.match(r.note ?? "", /turned off/);
  });

  it("scrubs the key if a model echoes it in its explanation", async () => {
    restoreFetch = mockGlobalFetch(() =>
      jsonResponse({ content: [{ type: "text", text: modelJson(`Your key ${FAKE_KEY} is fine. Use parameters.`, FIXED_CODE) }], stop_reason: "end_turn" }),
    ).restore;
    verifierReturning((f, code) => fakePatch(f, code, true));
    const r = await aiFix(makeFinding(), { provider: "anthropic", model: "m", apiKey: FAKE_KEY });
    assert.ok(r.explanation);
    assert.ok(!r.explanation!.includes(FAKE_KEY));
  });
});
