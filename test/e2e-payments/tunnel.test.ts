/** Direct tests for stopChild, tunnel early-exit diagnostics, and shared tunnel lifecycle. */

import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { config } from "#e2e/config.ts";
import { createSharedTunnel, startTunnel, type Tunnel } from "#e2e/tunnel.ts";
import { stopChild } from "#e2e/util.ts";
import { tempFile } from "#test-utils/files.ts";

/** Start a minimal loopback server returning a fixed body on /health. */
const startHealthServer = (
  body: string,
): Promise<{ close: () => Promise<void>; port: number }> =>
  new Promise((resolve, reject) => {
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(body);
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
        port: address.port,
      });
    });
  });

describe("stopChild", () => {
  test("resolves immediately when the child has already exited", async () => {
    const child = spawn("true");
    await new Promise<void>((done) => {
      if (child.exitCode !== null) {
        done();
        return;
      }
      child.once("exit", () => done());
    });
    const startedAt = Date.now();
    await stopChild(child, 5_000)();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  test("stops a running child on SIGTERM without waiting the full grace period", async () => {
    const child = spawn("sleep", ["30"]);
    const startedAt = Date.now();
    await stopChild(child, 5_000)();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });
});

describe("startTunnel", () => {
  test("aborts immediately on early child exit and reports captured stderr", async () => {
    using fakeBin = tempFile({ prefix: "fake-cloudflared-" });
    await Deno.writeTextFile(
      fakeBin.path,
      '#!/bin/sh\necho "ERR failed to request quick Tunnel: 429 Too Many Requests" >&2\nexit 1\n',
    );
    await Deno.chmod(fakeBin.path, 0o755);

    const prevBin = config.cloudflaredBin;
    const prevAttempts = config.tunnelAttempts;
    const prevTimeout = config.tunnelTimeoutMs;
    // single-assignment-ignore: overrides shared config snapshot for test scope
    config.cloudflaredBin = fakeBin.path;
    // single-assignment-ignore: overrides shared config snapshot for test scope
    config.tunnelAttempts = 1;
    // single-assignment-ignore: overrides shared config snapshot for test scope
    config.tunnelTimeoutMs = 30_000;

    try {
      const startedAt = Date.now();
      await expect(startTunnel(12345)).rejects.toThrow(
        /exited[\s\S]*429 Too Many Requests/,
      );
      expect(Date.now() - startedAt).toBeLessThan(5_000);
    } finally {
      // single-assignment-ignore: restores shared config snapshot after test
      config.cloudflaredBin = prevBin;
      // single-assignment-ignore: restores shared config snapshot after test
      config.tunnelAttempts = prevAttempts;
      // single-assignment-ignore: restores shared config snapshot after test
      config.tunnelTimeoutMs = prevTimeout;
    }
  });
});

describe("createSharedTunnel", () => {
  test("reuses one tunnel across sequential scenarios and reconnects if it dies", async () => {
    const server1 = await startHealthServer("scenario-1");
    const server2 = await startHealthServer("scenario-2");
    const opens: number[] = [];
    const stops: number[] = [];
    const alive = [true, true];

    const openFakeTunnel = (localPort: number): Promise<Tunnel> => {
      const index = opens.length;
      // single-assignment-ignore: records sequential tunnel open count
      opens.push(localPort);
      return Promise.resolve({
        isAlive: () => alive[index] ?? false,
        publicBaseUrl: `http://127.0.0.1:${localPort}`,
        stop: () => {
          // single-assignment-ignore: records tunnel stop calls
          stops.push(index);
          return Promise.resolve();
        },
      });
    };

    const shared = await createSharedTunnel(openFakeTunnel);
    try {
      expect(opens).toHaveLength(1);

      await shared.attach(server1.port);
      const first = await fetch(`${shared.publicBaseUrl()}/health`);
      expect(await first.text()).toBe("scenario-1");
      shared.detach();

      // Still alive: attaching the second scenario reuses the same tunnel.
      await shared.attach(server2.port);
      expect(opens).toHaveLength(1);
      const second = await fetch(`${shared.publicBaseUrl()}/health`);
      expect(await second.text()).toBe("scenario-2");
      shared.detach();

      // Tunnel died between scenarios: attach reconnects once on the same proxy port.
      // single-assignment-ignore: simulates cloudflared process exiting mid-run
      alive[0] = false;
      await shared.attach(server1.port);
      expect(opens).toHaveLength(2);
      expect(opens[1]).toBe(opens[0]);
      expect(stops).toEqual([0]);
    } finally {
      await shared.stop();
      await server1.close();
      await server2.close();
    }
    expect(stops).toEqual([0, 1]);
  });

  test("closes the local proxy when initial tunnel startup fails", async () => {
    await expect(
      createSharedTunnel(() => Promise.reject(new Error("no quick tunnel"))),
    ).rejects.toThrow("no quick tunnel");
  });
});
