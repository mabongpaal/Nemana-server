import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("health endpoint works without a secret", async () => {
  const response = await worker.fetch(new Request("https://example.test/health"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).service, "nemana-api");
});

test("API endpoints require the server secret", async () => {
  const response = await worker.fetch(
    new Request("https://example.test/v1/books/search?q=test"),
    {},
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "server_not_configured");
});

test("unsupported methods are rejected", async () => {
  const response = await worker.fetch(
    new Request("https://example.test/v1/books/search", { method: "POST" }),
    {},
  );
  assert.equal(response.status, 405);
});

test("invalid ISBN is rejected before calling upstream", async () => {
  const response = await worker.fetch(
    new Request("https://example.test/v1/books/isbn?isbn=123"),
    { ALADIN_TTB_KEY: "test-secret" },
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_isbn");
});

test("profile login reports missing server configuration", async () => {
  const response = await worker.fetch(new Request("https://example.test/v1/auth/google", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: "test" }) }), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "auth_not_configured");
});
