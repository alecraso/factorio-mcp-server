import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeBlueprintString, encodeBlueprintString } from "./codec.js";

test("encode then decode round-trips arbitrary JSON", () => {
  const original = { blueprint: { item: "blueprint", label: "test", version: 1 } };
  const encoded = encodeBlueprintString(original);
  assert.equal(encoded[0], "0");
  assert.deepEqual(decodeBlueprintString(encoded), original);
});

test("decode rejects a string with no data after the version byte", () => {
  assert.throws(() => decodeBlueprintString("0"), /too short/);
});

test("decode rejects non-base64/zlib garbage with a clear error", () => {
  assert.throws(() => decodeBlueprintString("0not-valid-base64-zlib-data"), /Failed to inflate/);
});
