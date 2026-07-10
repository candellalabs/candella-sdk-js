import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, canonicalJSON } from "../src/index.ts";

// Cross-language golden vector. This exact signature MUST also be produced by
// the Python SDK (tests/test_signing.py) and the server's verifier. If it ever
// changes, an implementation has drifted from the shared HMAC-SHA256 recipe.
test("golden signature vector matches every other SDK and the server", () => {
  const raw = '{"assetType":"stock","price":500,"quantity":10,"side":"BUY","symbol":"SPY"}';
  assert.equal(
    sign("candella-golden-secret", "1700000000000", raw),
    "3e935397c6cfb17495f4dfc1a2e1e09c5bbf02076284c02c0da6461ceab8dd55",
  );
});

test("canonicalJSON sorts keys recursively and stays compact", () => {
  assert.equal(canonicalJSON({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonicalJSON({ z: { y: 1, x: 2 } }), '{"z":{"x":2,"y":1}}');
  assert.equal(canonicalJSON([3, { b: 1, a: 2 }]), '[3,{"a":2,"b":1}]');
});

test("sign is deterministic for identical inputs", () => {
  assert.equal(sign("s", "1", "x"), sign("s", "1", "x"));
  assert.notEqual(sign("s", "1", "x"), sign("s", "1", "y"));
});
