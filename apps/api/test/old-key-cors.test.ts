/**
 * CORS on the real Express app. The process does not listen on the public port.
 * Requests go to a throwaway listener on port 0. Nothing is signed or sent.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

process.env.CONTINUUM_API_NO_LISTEN = "1";
process.env.CONTINUUM_DB = `/tmp/continuum-api-cors-${process.pid}.db`;
delete process.env.CONTINUUM_DEV_ORIGINS;

const SITE = "https://continuum.example";
process.env.PUBLIC_WEB_ORIGIN = SITE;

const { app } = await import("../src/server.ts");

const PATHS = [
  "/api/demo/try-old-key",
  "/api/demo/try-old-key/",
  "/API/demo/try-old-key",
  "/Api/Demo/Try-Old-Key/",
];
const OUTSIDE = "https://stranger.example";

function listen(): Promise<{ server: Server; base: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, base: `http://127.0.0.1:${addr.port}` });
    });
    server.on("error", reject);
  });
}

async function hit(base: string, method: string, path: string, origin: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      origin,
      "access-control-request-method": "POST",
      "content-type": "application/json",
    },
    body: method === "POST" ? "{}" : undefined,
  });
}

test("an outside origin gets no allow-origin header on the old-key paths", async () => {
  const { server, base } = await listen();
  try {
    for (const path of PATHS) {
      for (const method of ["OPTIONS", "POST"] as const) {
        const res = await hit(base, method, path, OUTSIDE);
        assert.equal(
          res.headers.get("access-control-allow-origin"),
          null,
          `${method} ${path} from ${OUTSIDE}`,
        );
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("the site origin is allowed on the old-key paths", async () => {
  const { server, base } = await listen();
  try {
    for (const path of PATHS) {
      for (const method of ["OPTIONS", "POST"] as const) {
        const res = await hit(base, method, path, SITE);
        assert.equal(
          res.headers.get("access-control-allow-origin"),
          SITE,
          `${method} ${path} from ${SITE}`,
        );
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
