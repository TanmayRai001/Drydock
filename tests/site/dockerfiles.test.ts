/** Dockerfile.vercel is a copy of Dockerfile, so a change to one must reach the other. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const read = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

it("Dockerfile.vercel differs from Dockerfile only inside its vercel blocks", () => {
  assert.equal(read("Dockerfile.vercel").replace(/^# vercel:begin\n[\s\S]*?^# vercel:end\n/gm, ""), read("Dockerfile"));
});

it("keeps local folder scans off on the public site", () => {
  assert.ok(!read("Dockerfile.vercel").split("\n").some((l) => !l.startsWith("#") && l.includes("DRYDOCK_ALLOW_LOCAL")));
});

it("tells Vercel to build the container, not a plain Next.js site without git", () => {
  assert.equal(JSON.parse(read("vercel.json")).framework, "container");
});

it("gives link previews the public address, not localhost", () => {
  assert.match(read("Dockerfile.vercel"), /^ARG NEXT_PUBLIC_SITE_URL=https:\/\/[a-z0-9.-]+\.vercel\.app$/m);
});
