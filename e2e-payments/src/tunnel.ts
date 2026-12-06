/**
 * Public HTTPS tunnel via cloudflared "quick tunnels" (no account needed).
 *
 * cloudflared preserves the incoming Host header, so the app's per-request
 * `loadEffectiveDomain()` resolves to the *.trycloudflare.com hostname. One
 * shared tunnel backs all scenarios in a paid job through `startTunnelProxy`,
 * avoiding repeated quick-tunnel registrations and rate limits.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { delay } from "#shared/now.ts";
import { attemptEveryCleanup } from "./cleanup.ts";
import { config } from "./config.ts";
import { log, warn } from "./log.ts";
import { startTunnelProxy } from "./tunnel-proxy.ts";
import { pollUntil, probeSignal, stopChild } from "./util.ts";

export interface Tunnel {
  isAlive: () => boolean;
  /** Public base URL, e.g. https://foo-bar.trycloudflare.com (no trailing slash). */
  publicBaseUrl: string;
  stop: () => Promise<void>;
}

/** One shared cloudflared tunnel routed dynamically to each scenario server. */
export interface SharedTunnel {
  attach: (serverPort: number) => Promise<void>;
  detach: () => void;
  publicBaseUrl: () => string;
  stop: () => Promise<void>;
}

type TunnelAttemptResult =
  | { ok: true; tunnel: Tunnel }
  | { ok: false; reason: string };

const TRYCLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const MAX_OUTPUT_LINES = 20;

const formatTail = (lines: readonly string[]): string =>
  lines.length > 0
    ? ` (cloudflared output: ${lines.slice(-6).join(" | ")})`
    : "";

const probeHealth = async (
  publicUrl: string,
  deadline: number,
): Promise<boolean> => {
  try {
    const res = await fetch(`${publicUrl}/health`, {
      signal: probeSignal(deadline),
    });
    const ok = res.ok;
    await res.body?.cancel();
    return ok;
  } catch {
    // tunnel edge not ready yet
    return false;
  }
};

/** Spawn cloudflared once and resolve to a live Tunnel, or a diagnostic failure. */
const attemptTunnel = async (
  localPort: number,
): Promise<TunnelAttemptResult> => {
  const child: ChildProcess = spawn(
    config.cloudflaredBin,
    ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${localPort}`],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let publicUrl: string | null = null;
  // single-assignment-ignore: records cloudflared child exit reason
  let exitReason: string | null = null;
  // single-assignment-ignore: bounded ring buffer of cloudflared output lines
  let outputLines: string[] = [];

  const scan = (chunk: Uint8Array | string): void => {
    const text =
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
    const match = text.match(TRYCLOUDFLARE_RE);
    if (match && !publicUrl) publicUrl = match[0];
    const fresh = text
      .split(/\r?\n/)
      .map((raw) => raw.trim())
      .filter((line) => line.length > 0);
    if (fresh.length > 0) {
      outputLines = [...outputLines, ...fresh].slice(-MAX_OUTPUT_LINES);
    }
  };
  child.stdout?.on("data", scan);
  child.stderr?.on("data", scan);
  child.once("error", (err) => {
    exitReason = `failed to spawn: ${err.message}`;
  });
  child.once("exit", (code, signal) => {
    exitReason = `exited (code=${code ?? "null"}, signal=${signal ?? "null"})`;
  });

  const stop = stopChild(child);
  const isAlive = (): boolean =>
    child.exitCode === null && child.signalCode === null;

  const deadline = Date.now() + config.tunnelTimeoutMs;
  while (Date.now() < deadline) {
    if (exitReason !== null) {
      await stop();
      return {
        ok: false,
        reason: `cloudflared ${exitReason}${formatTail(outputLines)}`,
      };
    }
    if (publicUrl && (await probeHealth(publicUrl, deadline))) {
      log(`Tunnel is live: ${publicUrl}`);
      return { ok: true, tunnel: { isAlive, publicBaseUrl: publicUrl, stop } };
    }
    await delay(1_000);
  }
  await stop();
  return {
    ok: false,
    reason: `tunnel not reachable within ${config.tunnelTimeoutMs}ms${formatTail(outputLines)}`,
  };
};

/**
 * Start a cloudflared quick tunnel, retrying on failure. Aborts each attempt
 * immediately when cloudflared exits early and reports captured stderr.
 */
export const startTunnel = async (localPort: number): Promise<Tunnel> => {
  const attempts = config.tunnelAttempts;
  // single-assignment-ignore: tracks last tunnel failure across retries
  let lastReason = `not reachable within ${config.tunnelTimeoutMs}ms`;
  for (let i = 1; i <= attempts; i++) {
    log(`Starting cloudflared quick tunnel… (attempt ${i}/${attempts})`);
    const result = await attemptTunnel(localPort);
    if (result.ok) return result.tunnel;
    lastReason = result.reason;
    if (i < attempts) {
      warn(`  ${lastReason}; retrying…`);
      await delay(2_000);
    }
  }
  throw new Error(
    `cloudflared tunnel did not become reachable after ${attempts} attempts ` +
      `of ${config.tunnelTimeoutMs}ms each: ${lastReason}`,
  );
};

/** Verify that the public tunnel routes `/health` to the attached server. */
const verifyAttachedHealth = async (publicUrl: string): Promise<void> => {
  const healthy = await pollUntil(
    config.tunnelTimeoutMs,
    async (deadline) =>
      (await probeHealth(publicUrl, deadline)) ? true : null,
    500,
  );
  if (healthy) return;
  throw new Error(
    `shared tunnel ${publicUrl} did not route /health to the scenario server within ${config.tunnelTimeoutMs}ms`,
  );
};

/** Build a shared tunnel over a local forwarder using the given opener. */
export const createSharedTunnel = async (
  openTunnel: (localPort: number) => Promise<Tunnel>,
): Promise<SharedTunnel> => {
  const proxy = await startTunnelProxy();
  // single-assignment-ignore: holds active tunnel across mid-run reconnects
  let tunnel: Tunnel;
  try {
    tunnel = await openTunnel(proxy.port);
  } catch (error) {
    await proxy.close();
    throw error;
  }

  return {
    attach: async (serverPort: number): Promise<void> => {
      if (!tunnel.isAlive()) {
        warn(
          "Shared cloudflared tunnel exited between scenarios; reconnecting…",
        );
        await tunnel.stop();
        tunnel = await openTunnel(proxy.port);
      }
      proxy.attach(serverPort);
      await verifyAttachedHealth(tunnel.publicBaseUrl);
    },
    detach: () => proxy.detach(),
    publicBaseUrl: () => tunnel.publicBaseUrl,
    stop: async () => {
      proxy.detach();
      await attemptEveryCleanup([
        { name: "cloudflared tunnel", run: () => tunnel.stop() },
        { name: "tunnel proxy", run: () => proxy.close() },
      ]);
    },
  };
};

/** Start one shared cloudflared tunnel for the duration of a paid e2e job. */
export const startSharedTunnel = (): Promise<SharedTunnel> =>
  createSharedTunnel(startTunnel);

/** No-op passthrough used when a target does not need a public URL. */
export const noTunnel = (localBaseUrl: string): Tunnel => ({
  isAlive: () => true,
  publicBaseUrl: localBaseUrl,
  stop: () => Promise.resolve(),
});
