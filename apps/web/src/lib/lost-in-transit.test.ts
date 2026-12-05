import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, lostInTransit } from "./api";

test("a proxy's error page or a dropped connection is lost in transit; the API's own answer is not", () => {
  assert.equal(lostInTransit(new ApiError("500 Internal Server Error", 500)), true);
  assert.equal(lostInTransit(new ApiError("524", 524)), true);
  assert.equal(lostInTransit(new ApiError("502 Bad Gateway", 502)), true);
  assert.equal(lostInTransit(new TypeError("Failed to fetch")), true);
  assert.equal(lostInTransit(new ApiError("payment could not be settled", 500, { fromApi: true })), false);
  assert.equal(lostInTransit(new ApiError("an exercise is already running", 409, { fromApi: true })), false);
  assert.equal(lostInTransit(new ApiError("cooling down", 429, { fromApi: true })), false);
  assert.equal(lostInTransit(new ApiError("the payment could not be settled in time", 503, { fromApi: true })), false);
});
