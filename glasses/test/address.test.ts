import assert from "node:assert/strict";
import test from "node:test";
import { packageOrigins, readPairing, serverAddress } from "../src/address.ts";

const allowed = ["https://one.test", "https://two.test:1234", "https://[::1]:8443"];

test("blank setup, exact permissions and setup URLs with optional path and port", () => {
  assert.throws(() => serverAddress("", allowed));
  assert.throws(() => serverAddress("one.test", []), /permission/);
  assert.equal(serverAddress(" ONE.TEST/ ", allowed), allowed[0]);
  assert.equal(serverAddress("https://two.test:1234/prefix/v1/chat/completions/", allowed), allowed[1] + "/prefix");
  assert.equal(serverAddress("https://[::1]:8443/v1/", allowed), allowed[2]);
  for (const name of ["two.test", "other.test", "one.test.evil.test", "sub.one.test", "one.test:444"]) {
    assert.throws(() => serverAddress(name, allowed), /permission/);
  }
});

test("reject ambiguous addresses and restrict HTTP to loopback development", () => {
  for (const input of ["https://", "https:///one.test", "//one.test", "http://one.test", "ftp://one.test",
    "user:pass@one.test", "user@one.test", "https://@one.test", "one.test?key=abc", "one.test#key",
    "*.test", "one.test\\x", "one.test\n/path", "one.test/a/../b", "one.test/%2E%2E/"]) {
    assert.throws(() => serverAddress(input, undefined), input);
  }
  assert.equal(serverAddress("http://127.0.0.1:8080", undefined), "http://127.0.0.1:8080");
  assert.throws(() => serverAddress("http://localhost", ["http://localhost"]));
  assert.throws(() => packageOrigins(["http://localhost"]));
  assert.throws(() => packageOrigins([]));
  assert.deepEqual(packageOrigins(["one.test/v1", "https://one.test", "two.test:1234/path"]), allowed.slice(0, 2));
});

test("a saved token is bound to its canonical base, including the path, and never migrates to another host", () => {
  const original = { server: allowed[0] + "/dot", token: "a".repeat(64) };
  const raw = JSON.stringify(original);
  assert.deepEqual(readPairing(raw, allowed), original);
  assert.equal(readPairing(raw, allowed.slice(1)), undefined);
  for (const input of ["", "{", "null", original.token, JSON.stringify({ ...original, server: "one.test" }),
    JSON.stringify({ ...original, token: "short" })]) {
    assert.equal(readPairing(input, allowed), undefined);
  }
});
