/** Direct tests for the local HTTP forwarder backing the shared tunnel. */

import { Buffer } from "node:buffer";
import { request } from "node:http";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { startTunnelProxy } from "#e2e/tunnel-proxy.ts";
import {
  withFreshPortWhileTaken,
  withHeldPort,
  withRetriedBindPort,
} from "#test-utils/stripe-mock/ports.ts";
import { startLoopbackServer } from "./loopback.ts";

/** Send a raw HTTP request (preserving custom Host headers fetch forbids). */
const sendRawHttp = (
  port: number,
  options: {
    body: string;
    headers: Record<string, string>;
    method: string;
    path: string;
  },
): Promise<{
  body: string;
  headers: Record<string, string | string[] | undefined>;
  status: number;
}> =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        headers: options.headers,
        hostname: "127.0.0.1",
        method: options.method,
        path: options.path,
        port,
        setHost: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          // single-assignment-ignore: buffers raw HTTP response chunks
          chunks.push(chunk);
        });
        res.on("end", () =>
          resolve({
            body: Buffer.concat(chunks).toString("utf8"),
            headers: res.headers,
            status: Number(res.statusCode),
          }),
        );
      },
    );
    req.once("error", reject);
    req.end(options.body);
  });

describe("startTunnelProxy", () => {
  it("answers /health with 200 and rejects other routes with 503 while idle", async () => {
    const proxy = await startTunnelProxy();
    try {
      const health = await fetch(`http://127.0.0.1:${proxy.port}/health`);
      expect(health.status).toBe(200);
      expect(await health.text()).toBe("ok");

      const other = await fetch(
        `http://127.0.0.1:${proxy.port}/payment/webhook`,
        { body: "{}", method: "POST" },
      );
      expect(other.status).toBe(503);
      await other.body?.cancel();
    } finally {
      await proxy.close();
    }
  });

  it("forwards requests verbatim including Host, signature, raw body, redirects, and Set-Cookie", async () => {
    const backend1 = await startLoopbackServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        // single-assignment-ignore: buffers incoming HTTP body chunks
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (req.url === "/health") {
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("backend-1-health");
          return;
        }
        const rawBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(303, {
          location: "/payment/success",
          "set-cookie": ["a=1; Path=/", "b=2; HttpOnly"],
          "x-echo-body": rawBody,
          "x-echo-host": String(req.headers.host ?? ""),
          "x-echo-sig": String(req.headers["stripe-signature"] ?? ""),
        });
        res.end("forwarded");
      });
    });
    const backend2 = await startLoopbackServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("backend-2");
    });
    const proxy = await startTunnelProxy();

    try {
      proxy.attach(backend1.port);

      // Once attached, /health reaches the real scenario server rather than idle.
      const health = await fetch(`http://127.0.0.1:${proxy.port}/health`);
      expect(health.status).toBe(200);
      expect(await health.text()).toBe("backend-1-health");

      const res = await sendRawHttp(proxy.port, {
        body: '{"id":"evt_123"}',
        headers: {
          host: "shared-slug.trycloudflare.com",
          "stripe-signature": "t=1,v1=abc",
        },
        method: "POST",
        path: "/payment/webhook",
      });
      expect(res.status).toBe(303);
      expect(res.headers.location).toBe("/payment/success");
      expect(res.headers["x-echo-host"]).toBe("shared-slug.trycloudflare.com");
      expect(res.headers["x-echo-sig"]).toBe("t=1,v1=abc");
      expect(res.headers["x-echo-body"]).toBe('{"id":"evt_123"}');
      expect(res.headers["set-cookie"]).toEqual([
        "a=1; Path=/",
        "b=2; HttpOnly",
      ]);
      expect(res.body).toBe("forwarded");

      // Re-attaching switches the backend without restarting the proxy.
      proxy.attach(backend2.port);
      const switched = await fetch(`http://127.0.0.1:${proxy.port}/anything`);
      expect(switched.status).toBe(200);
      expect(await switched.text()).toBe("backend-2");

      // Detaching restores idle 503 behavior.
      proxy.detach();
      const detached = await fetch(`http://127.0.0.1:${proxy.port}/anything`);
      expect(detached.status).toBe(503);
      await detached.body?.cancel();
    } finally {
      await proxy.close();
      await backend1.close();
      await backend2.close();
    }
  });

  it("binds a requested loopback port when one is specified", () =>
    withRetriedBindPort(async (chosenPort) => {
      const proxy = await startTunnelProxy(chosenPort);
      try {
        expect(proxy.port).toBe(chosenPort);
        const health = await fetch(`http://127.0.0.1:${chosenPort}/health`);
        expect(health.status).toBe(200);
        expect(await health.text()).toBe("ok");
      } finally {
        await proxy.close();
      }
    }));

  it("rejects with AddrInUse when the requested loopback port is already held", () =>
    withHeldPort(async (heldPort) => {
      await expect(startTunnelProxy(heldPort)).rejects.toThrow(
        Deno.errors.AddrInUse,
      );
    }));

  it("returns 502 cleanly when the attached backend refuses connections", async () => {
    const proxy = await startTunnelProxy();
    try {
      await withFreshPortWhileTaken(
        async (deadPort) => {
          proxy.attach(deadPort);
          const res = await fetch(`http://127.0.0.1:${proxy.port}/health`);
          await res.body?.cancel();
          if (res.status === 502) return false;
          // Another worker can bind deadPort before this request arrives.
          try {
            const conn = await Deno.connect({
              hostname: "127.0.0.1",
              port: deadPort,
            });
            conn.close();
            return true;
          } catch {
            expect(res.status).toBe(502);
            return false;
          }
        },
        () => "The unused backend port kept being taken",
      );
    } finally {
      await proxy.close();
    }
  });
});
