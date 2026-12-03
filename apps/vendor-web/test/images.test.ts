import { test } from "node:test";
import assert from "node:assert/strict";
import { fitWithin, MAX_UPLOAD_BYTES, PHOTO_MAX_SIDE } from "../src/lib/images";

test("photos are shrunk to the longest side, never enlarged", () => {
  assert.deepEqual(fitWithin(4000, 3000, PHOTO_MAX_SIDE), { width: 1600, height: 1200 });
  assert.deepEqual(fitWithin(800, 600, PHOTO_MAX_SIDE), { width: 800, height: 600 });
  assert.equal(MAX_UPLOAD_BYTES, 4 * 1024 * 1024);
});
