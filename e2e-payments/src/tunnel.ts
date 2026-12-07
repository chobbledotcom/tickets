/**
 * Public HTTPS ingress for paid e2e runs:
 * - External reverse proxy mode when `E2E_PUBLIC_URL` is set (for example Caddy
 *   on `chobble` reaching the runner over Tailscale on `E2E_PROXY_PORT`).
 * - Unauthenticated cloudflared quick tunnel as the local fallback.
 *
 * Both modes preserve the incoming Host header so `loadEffectiveDomain()`
 * resolves to the public hostname, and route through `startTunnelProxy` to each
 * scenario's fresh local app server.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { delay } from "#shared/now.ts";
import { attemptEveryCleanup } from "./cleanup.ts";
import {
  config,
  type ExternalTunnelConfig,
  externalTunnelConfig,
} from "./config.ts";
import { log, warn } from "./log.ts";
import { startTunnelProxy, type TunnelProxy } from "./tunnel-proxy.ts";
import {
  attemptNumbers,
  pollUntil,
  probeHealthUrl,
  stopChild,
  waitForChildReady,
  watchChildExit,
} from "./util.ts";

export interface Tunnel {
  isAlive: () => boolean;
  /** Public base URL, e.g. https://tickets-e2e.chobble.com (no trailing slash). */
  publicBaseUrl: string;
  stop: () => Promise<void>;
}

/** One shared public ingress routed dynamically to each scenario server. */
export interface SharedTunnel {
  attach: (serverPort: number) => Promise<void>;
  detach: () => void;
  publicBaseUrl: () => string;
  stop: () => Promise<void>;
}

type TunnelAttemptResult =
  | { ok: true; tunnel: Tunnel }
  | { ok: false; reason: string };

type HealthProbe = (publicUrl: string, deadline: number) => Promise<boolean>;

const TRYCLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const MAX_OUTPUT_LINES = 20;

const formatTail = (lines: readonly string[]): string =>
  lines.length > 0
    ? ` (cloudflared output: ${lines.slice(-6).join(" | ")})`
    : "";

/** Spawn cloudflared once and resolve to a live Tunnel, or a diagnostic failure. */
const attemptTunnel = async (
  localPort: number,
): Promise<TunnelAttemptResult> => {
  const child: ChildProcess = spawn(
    config.cloudflaredBin,
    ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${localPort}`],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  // single-assignment-ignore: captures trycloudflare URL from child output
  let publicUrl: string | null = null;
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
  const exitReason = watchChildExit(child);

  const stop = stopChild(child);
  const isAlive = (): boolean =>
    child.exitCode === null && child.signalCode === null;

  const ready = await waitForChildReady({
    exitReason,
    formatExit: (exited) => `cloudflared ${exited}${formatTail(outputLines)}`,
    formatTimeout: () =>
      `tunnel not reachable within ${config.tunnelTimeoutMs}ms${formatTail(outputLines)}`,
    intervalMs: 1_000,
    probe: async (deadline) =>
      publicUrl && (await probeHealthUrl(publicUrl, deadline))
        ? { isAlive, publicBaseUrl: publicUrl, stop }
        : null,
    stop,
    timeoutMs: config.tunnelTimeoutMs,
  });
  if (!ready.ok) return ready;
  log(`Tunnel is live: ${ready.value.publicBaseUrl}`);
  return { ok: true, tunnel: ready.value };
};

/**
 * Start a cloudflared quick tunnel, retrying on failure. Aborts each attempt
 * immediately when cloudflared exits early and reports captured stderr.
 */
export const startTunnel = async (localPort: number): Promise<Tunnel> => {
  const attempts = config.tunnelAttempts;
  // single-assignment-ignore: tracks last tunnel failure across retries
  let lastReason = `not reachable within ${config.tunnelTimeoutMs}ms`;
  for (const attempt of attemptNumbers(attempts)) {
    log(`Starting cloudflared quick tunnel… (attempt ${attempt}/${attempts})`);
    const result = await attemptTunnel(localPort);
    if (result.ok) return result.tunnel;
    lastReason = result.reason;
    if (attempt < attempts) {
      warn(`  ${lastReason}; retrying…`);
      await delay(2_000 * attempt);
    }
  }
  throw new Error(
    `cloudflared tunnel did not become reachable after ${attempts} attempts ` +
      `of ${config.tunnelTimeoutMs}ms each: ${lastReason}`,
  );
};

/** Verify that the public URL routes `/health` to the local proxy/server. */
const verifyPublicHealth = async (
  publicUrl: string,
  failureMessage: string,
  probe: HealthProbe = probeHealthUrl,
): Promise<void> => {
  const healthy = await pollUntil(
    config.tunnelTimeoutMs,
    async (deadline) => ((await probe(publicUrl, deadline)) ? true : null),
    500,
  );
  if (healthy) return;
  throw new Error(failureMessage);
};

const attachableSharedTunnel = (
  proxy: TunnelProxy,
  initialTunnel: Tunnel,
  reconnect: () => Promise<Tunnel>,
  probe: HealthProbe = probeHealthUrl,
): SharedTunnel => {
  // single-assignment-ignore: holds active tunnel across mid-run reconnects
  let tunnel = initialTunnel;
  return {
    attach: async (serverPort: number): Promise<void> => {
      if (!tunnel.isAlive()) {
        warn(
          "Shared cloudflared tunnel exited between scenarios; reconnecting…",
        );
        await tunnel.stop();
        tunnel = await reconnect();
      }
      proxy.attach(serverPort);
      await verifyPublicHealth(
        tunnel.publicBaseUrl,
        `shared tunnel ${tunnel.publicBaseUrl} did not route /health to the scenario server within ${config.tunnelTimeoutMs}ms`,
        probe,
      );
    },
    detach: () => proxy.detach(),
    publicBaseUrl: () => tunnel.publicBaseUrl,
    stop: async () => {
      proxy.detach();
      await attemptEveryCleanup([
        { name: "tunnel", run: () => tunnel.stop() },
        { name: "tunnel proxy", run: () => proxy.close() },
      ]);
    },
  };
};

const openWithProxy = async (
  proxy: TunnelProxy,
  open: (proxy: TunnelProxy) => Promise<SharedTunnel>,
): Promise<SharedTunnel> => {
  try {
    return await open(proxy);
  } catch (error) {
    await proxy.close();
    throw error;
  }
};

/** Build a shared tunnel over a local forwarder using the given opener. */
export const createSharedTunnel = async (
  openTunnel: (localPort: number) => Promise<Tunnel>,
): Promise<SharedTunnel> =>
  openWithProxy(await startTunnelProxy(), async (proxy) => {
    const tunnel = await openTunnel(proxy.port);
    return attachableSharedTunnel(proxy, tunnel, () => openTunnel(proxy.port));
  });

/** Bind the local forwarder for an external reverse proxy (for example Caddy
 * over Tailscale) and verify the public URL reaches `/health` before scenarios run. */
export const startExternalSharedTunnel = async (
  ext: ExternalTunnelConfig,
  probe: HealthProbe = probeHealthUrl,
): Promise<SharedTunnel> => {
  log(
    `Binding external tunnel proxy on ${ext.host}:${ext.port} for ${ext.publicBaseUrl}…`,
  );
  return openWithProxy(
    await startTunnelProxy(ext.port, ext.host),
    async (proxy) => {
      await verifyPublicHealth(
        ext.publicBaseUrl,
        `external tunnel ${ext.publicBaseUrl} did not reach local proxy ${ext.host}:${ext.port} within ${config.tunnelTimeoutMs}ms`,
        probe,
      );
      log(`External tunnel is live: ${ext.publicBaseUrl}`);
      const staticTunnel = noTunnel(ext.publicBaseUrl);
      return attachableSharedTunnel(
        proxy,
        staticTunnel,
        () => Promise.resolve(staticTunnel),
        probe,
      );
    },
  );
};

/** Start one shared public tunnel for the duration of a paid e2e job. */
export const startSharedTunnel = (): Promise<SharedTunnel> => {
  const external = externalTunnelConfig();
  return external
    ? startExternalSharedTunnel(external)
    : createSharedTunnel(startTunnel);
};

/** No-op passthrough used when a target does not need a public URL. */
export const noTunnel = (localBaseUrl: string): Tunnel => ({
  isAlive: () => true,
  publicBaseUrl: localBaseUrl,
  stop: () => Promise.resolve(),
});
