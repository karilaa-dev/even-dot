import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { BridgeError, createBridge, turnID, validToken } from "../src/api.ts";

const token = "a".repeat(32);
const origin = "https://dot.test";
const api = createBridge(origin, token);

function transport(t: TestContext, responses: (Response | Error)[]) {
  const calls: Request[] = [];
  const fake: typeof fetch = async (url, init) => {
    const request = new Request(url, init);
    calls.push(request);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    assert.ok(next, "unexpected network call");
    return next;
  };
  t.mock.method(globalThis, "fetch", fake);
  return calls;
}

test("pairing checks the model and explicit voice capability without messaging Dot", async t => {
  const models = { data: [{ id: "openclaw" }] };
  const calls = transport(t, [
    Response.json(models, { headers: { "X-Even-Dot-Voice": "1" } }),
    Response.json(models, { headers: { "X-Even-Dot-Voice": "0" } }),
    Response.json(models),
    Response.json({ data: [] }, { headers: { "X-Even-Dot-Voice": "1" } }),
  ]);
  assert.equal(await api.connect(), true);
  assert.equal(await api.connect(), false);
  await assert.rejects(api.connect(), /version/);
  await assert.rejects(api.connect(), /version/);
  for (const request of calls) {
    assert.equal(request.url, origin + "/v1/models");
    assert.equal(request.method, "GET");
    assert.equal(request.headers.get("Authorization"), "Bearer " + token);
    assert.equal(request.redirect, "error");
    assert.equal(request.credentials, "omit");
    assert.equal(request.cache, "no-store");
    assert.equal(request.referrerPolicy, "no-referrer");
  }
  for (const bad of ["", "a".repeat(31), "@".repeat(32), "a".repeat(129), token + "\n"]) {
    assert.throws(() => createBridge(origin, bad), BridgeError);
  }
  assert.ok(validToken("A_-1".repeat(32)));
});

test("voice is binary, asking sends just one user turn, and recovery is read-only", async t => {
  const turn = turnID();
  assert.match(turn, /^[0-9a-f]{64}$/);
  assert.notEqual(turn, turnID());
  const calls = transport(t, [
    Response.json({ text: "  Is it open?  " }),
    Response.json({ choices: [{ message: { content: "Yes." } }] }),
    Response.json({ turn, text: "Yes.\n\nUntil 5." }),
    new Response(null, { status: 204 }),
    Response.json({ turn: turnID(), text: "From a different turn" }),
  ]);
  const pcm = new Uint8Array([0, 255, 128, 42]);
  const cancel = new AbortController();
  const text = await api.transcribe(pcm, cancel.signal);
  assert.equal(text, "Is it open?");
  assert.equal(calls[0].url, origin + "/v1/audio/transcriptions");
  assert.equal(calls[0].headers.get("Content-Type"), "application/octet-stream");
  assert.deepEqual(new Uint8Array(await calls[0].arrayBuffer()), pcm);
  assert.equal(await api.ask(text, turn), "Yes.");
  assert.equal(calls[1].url, origin + "/v1/chat/completions");
  assert.equal(calls[1].method, "POST");
  assert.deepEqual(await calls[1].json(), {
    model: "openclaw", stream: false, messages: [{ role: "user", content: text }],
  });
  assert.deepEqual(await api.replies(turn), { turn, text: "Yes.\n\nUntil 5." });
  assert.equal(calls[2].method, "GET");
  assert.equal(calls[2].url, origin + "/v1/replies");
  for (const req of calls.slice(1)) assert.equal(req.headers.get("X-Even-Dot-Turn"), turn);
  assert.equal(await api.replies(), null);
  assert.equal(calls[3].headers.has("X-Even-Dot-Turn"), false);
  await assert.rejects(api.replies(turn), /version/);
});

test("failed and malformed POSTs are never retried and never display the server's error body", async t => {
  const calls = transport(t, [
    new Error("lost connection"),
    Response.json({ choices: [] }),
    new Response("sensitive provider details", { status: 401 }),
    new Response("sensitive provider details", { status: 409 }),
  ]);
  for (const status of [0, 0, 401, 409]) {
    await assert.rejects(api.ask("Hello", turnID()), error =>
      error instanceof BridgeError && error.status === status && !error.message.includes("sensitive"));
  }
  assert.equal(calls.length, 4);
});
