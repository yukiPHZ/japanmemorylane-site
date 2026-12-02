import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { verifyRequestGuard } from "../functions/_lib/guard.js";
import { onRequestPost } from "../functions/api/poem.js";

const server = readFileSync(new URL("../functions/api/poem.js", import.meta.url), "utf8");
const frontend = readFileSync(new URL("../public/main.js", import.meta.url), "utf8");
const valid = { japanese_poem: "窓の端に\n昨日の雨が\n残っていた", english_poem: "Rain remains,\nat the window.", mood_tags: ["rain", "quiet"] };
const origin = "https://japanmemorylane.com";

function submitPoem() {
  const body = new FormData();
  body.set("image", new File([Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)], "moment.jpg", { type: "image/jpeg" }));
  const request = new Request(`${origin}/api/poem`, { method: "POST", headers: { origin }, body });
  return onRequestPost({ request, env: { OPENAI_API_KEY: "test-key" } });
}

test("server accepts a short three-column poem", async (t) => {
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ output_text: JSON.stringify(valid) }));
  const response = await submitPoem();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), valid);
  assert.equal(provider.mock.callCount(), 1);
});

test("server rejects malformed poems without another provider request", async (t) => {
  t.mock.method(console, "error", () => {});
  let poem;
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ output_text: JSON.stringify(poem) }));
  const malformed = [];
  for (const japanese of ["", "窓に\n雨の跡", "窓に\n雨が\nまだ\n残る", "窓に\nrope\n残った", "窓に\nｓｈａｄｏｗ\n残った", "窓に\n。\n残った", "窓に\n。。。\n。。。", "一".repeat(90)]) {
    malformed.push({ ...valid, japanese_poem: japanese });
  }
  for (const tags of [[], [null], [""], ["rain", 2], Array(6).fill("quiet")]) {
    malformed.push({ ...valid, mood_tags: tags });
  }
  malformed.push({ ...valid, english_poem: " " });
  for (const [index, candidate] of malformed.entries()) {
    poem = candidate;
    const response = await submitPoem();
    assert.equal((await response.json()).stage, "schema_validation");
    assert.equal(provider.mock.callCount(), index + 1);
  }
});

test("request guard enforces the production origin and 6 MiB payload limit before poem processing", async (t) => {
  const provider = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected provider call"); });
  const request = (headers) => new Request(`${origin}/api/poem`, { method: "POST", headers });
  const limit = 6 * 1024 * 1024;
  assert.equal(await verifyRequestGuard(request({ origin, "content-length": String(limit) }), {}), null);
  for (const [headers, status] of [
    [{}, 403],
    [{ origin: "https://example.com" }, 403],
    [{ origin, "content-length": "invalid" }, 400],
    [{ origin, "content-length": String(limit + 1) }, 413],
  ]) {
    assert.equal((await verifyRequestGuard(request(headers), {})).status, status);
    assert.equal((await onRequestPost({ request: request(headers), env: {} })).status, status);
  }
  assert.equal(provider.mock.callCount(), 0);
});
test("canvas composition and provider writing prompt remain unchanged", () => {
  const before = execFileSync("git", ["show", "8536a82:public/main.js"], { encoding: "utf8" });
  const canvas = (source) => source.slice(source.indexOf("const createCurrentTanzakuCanvas"), source.indexOf("const exportCurrentTanzaku"));
  assert.equal(canvas(frontend).replace(/\r/g, ""), canvas(before).replace(/\r/g, ""));
  const priorServer = execFileSync("git", ["show", "8536a82:functions/api/poem.js"], { encoding: "utf8" });
  const prompt = (source) => source.slice(source.indexOf("const generationPrompt"), source.indexOf("const jsonHeaders")).replace(/\r/g, "");
  assert.equal(prompt(server), prompt(priorServer));
  assert.match(server, /store: false/);
  assert.doesNotMatch(server, /bodyHead:|outputHead:|stack: error/);
});
test("static gate controls and photo handling anchor exist without duplicate ids", () => {
  for (const path of ["../public/index.html", "../public/colophon/index.html"]) {
    const html = readFileSync(new URL(path, import.meta.url), "utf8");
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length);
  }
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /name="mobile-web-app-capable" content="yes"/);
  assert.match(html, /<button[^>]*id="journeyBack"/);
  assert.match(html, /role="status" aria-live="polite"/);
});
