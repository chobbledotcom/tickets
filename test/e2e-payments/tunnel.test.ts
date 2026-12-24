/** Direct tests for stopChild, tunnel early-exit diagnostics, and shared tunnel lifecycle. */

import { spawn } from "node:child_process";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  createSharedTunnel,
  startExternalSharedTunnel,
  startTunnel,
  type Tunnel,
} from "#e2e/tunnel.ts";
import { startTunnelProxy } from "#e2e/tunnel-proxy.ts";
import { stopChild } from "#e2e/util.ts";
import { withRetriedBindPort } from "#test-utils/stripe-mock/ports.ts";
import { withFakeHarnessBin } from "./fake-bin.ts";
import { type LoopbackServer, startLoopbackServer } from "./loopback.ts";

/** Start a minimal loopback server returning a fixed body on /health. */
const startHealthServer = (body: string): Promise<LoopbackServer> =>
  startLoopbackServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(body);
  });

describe("stopChild", () => {
  it("resolves immediately when the child has already exited", async () => {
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

  it("stops a running child on SIGTERM without waiting the full grace period", async () => {
    const child = spawn("sleep", ["30"]);
    const startedAt = Date.now();
    await stopChild(child, 5_000)();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });
});

/** Run one test with a fake cloudflared script and temporary tunnel config. */
const withFakeCloudflared = (
  scriptBody: string,
  options: { attempts: number; timeoutMs: number },
  run: () => Promise<void>,
): Promise<void> =>
  withFakeHarnessBin(
    "fake-cloudflared-",
    scriptBody,
    (binPath) => ({
      cloudflaredBin: binPath,
      tunnelAttempts: options.attempts,
      tunnelTimeoutMs: options.timeoutMs,
    }),
    run,
  );

describe("startTunnel", () => {
  it("aborts immediately on early child exit and reports captured stderr", async () => {
    await withFakeCloudflared(
      '#!/bin/sh\necho "ERR failed to request quick Tunnel: 429 Too Many Requests" >&2\nexit 1\n',
      { attempts: 1, timeoutMs: 30_000 },
      async () => {
        const startedAt = Date.now();
        await expect(startTunnel(12345)).rejects.toThrow(
          /exited[\s\S]*429 Too Many Requests/,
        );
        expect(Date.now() - startedAt).toBeLessThan(5_000);
      },
    );
  });
});

describe("createSharedTunnel", () => {
  it("reuses one tunnel across sequential scenarios and reconnects if it dies", async () => {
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

  it("closes the local proxy when initial tunnel startup fails", async () => {
    await expect(
      createSharedTunnel(() => Promise.reject(new Error("no quick tunnel"))),
    ).rejects.toThrow("no quick tunnel");
  });
});

const expectUnhealthyExternalTunnelError = async (
  chosenPort: number,
): Promise<unknown> => {
  try {
    const shared = await startExternalSharedTunnel(
      {
        host: "127.0.0.1",
        port: chosenPort,
        publicBaseUrl: "https://tickets-e2e.chobble.com",
      },
      () => Promise.resolve(false),
    );
    await shared.stop();
  } catch (error) {
    if (error instanceof Deno.errors.AddrInUse) throw error;
    return error;
  }
  throw new Error("Expected startExternalSharedTunnel to reject");
};

describe("startExternalSharedTunnel", () => {
  it("binds the configured proxy port, verifies public health, and forwards attached traffic", async () => {
    const backend = await startHealthServer("external-backend");
    try {
      await withRetriedBindPort(async (chosenPort) => {
        const shared = await startExternalSharedTunnel(
          {
            host: "127.0.0.1",
            port: chosenPort,
            publicBaseUrl: "https://tickets-e2e.chobble.com",
          },
          async (publicUrl) => {
            expect(publicUrl).toBe("https://tickets-e2e.chobble.com");
            const res = await fetch(`http://127.0.0.1:${chosenPort}/health`);
            const ok = res.ok;
            await res.body?.cancel();
            return ok;
          },
        );
        try {
          expect(shared.publicBaseUrl()).toBe(
            "https://tickets-e2e.chobble.com",
          );
          await shared.attach(backend.port);
          const forwarded = await fetch(
            `http://127.0.0.1:${chosenPort}/health`,
          );
          expect(await forwarded.text()).toBe("external-backend");
          shared.detach();
        } finally {
          await shared.stop();
        }
      });
    } finally {
      await backend.close();
    }
  });

  it("closes the proxy when the external public URL never becomes healthy", () =>
    withFakeCloudflared(
      "#!/bin/sh\nexit 0\n",
      { attempts: 1, timeoutMs: 200 },
      () =>
        withRetriedBindPort(async (chosenPort) => {
          const startError =
            await expectUnhealthyExternalTunnelError(chosenPort);
          expect(String(startError)).toMatch(
            /external tunnel https:\/\/tickets-e2e\.chobble\.com did not reach local proxy 127\.0\.0\.1:/,
          );

          // Port must be released after startup failure.
          const rebound = await startTunnelProxy(chosenPort, "127.0.0.1");
          try {
            expect(rebound.port).toBe(chosenPort);
          } finally {
            await rebound.close();
          }
        }),
    ));
});
