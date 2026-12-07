/**
 * Boots the real Deno app server as a child process against a throwaway local
 * libsql file DB, and tears it down. This is the *actual* production entrypoint
 * (src/index.ts) — no mocks, no in-process test harness.
 */

import { type ChildProcess, spawn } from "node:child_process";
import {
  createWriteStream,
  mkdirSync,
  rmSync,
  type WriteStream,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";
import { log, warn } from "./log.ts";
import {
  attemptNumbers,
  probeHealthUrl,
  stopChild,
  waitForChildReady,
  watchChildExit,
} from "./util.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");

/** The one artifact root every harness module writes under — screenshots,
 * journals, Cucumber reports, and server logs all derive from the configured
 * directory here, so `E2E_ARTIFACTS_DIR` moves all of them together. */
export const artifactsRoot = join(
  repoRoot,
  "e2e-payments",
  config.artifactsDir,
);

export interface AppServer {
  /** The exact libsql URL of this server's fresh ephemeral database. */
  dbUrl: string;
  /** Local base URL, e.g. http://127.0.0.1:38123 */
  localBaseUrl: string;
  /** Path to the app server's captured stdout/stderr log. */
  logPath: string;
  port: number;
  stop: () => Promise<void>;
}

/** Pick a port outside Linux's default ephemeral range (32768–60999). */
const pickPort = (): number => 19_000 + Math.floor(Math.random() * 11_000);

const DEFAULT_BOOT_ATTEMPTS = 3;

type ServerAttemptResult =
  | { ok: true; server: AppServer }
  | { ok: false; reason: string };

/** The child's env without NTFY_URL and SENTRY_URL (the app under test must
 * never notify) and without TEST_SUPPRESS_DEBUG_LOGS — the harness reads the
 * app's debug log lines as evidence (provider ids, webhook processing,
 * refusal counts), so an inherited suppression flag would blind those
 * assertions. */
const appServerEnv = (
  env: Record<string, string | undefined>,
): Record<string, string | undefined> => {
  const {
    NTFY_URL: _droppedNtfy,
    SENTRY_URL: _droppedSentry,
    TEST_SUPPRESS_DEBUG_LOGS: _droppedSuppress,
    ...rest
  } = env;
  return rest;
};

/** Build the static client assets the app reads at import time. Run once. */
export const buildStaticAssets = async (): Promise<void> => {
  log("Building static assets (deno task build:static)…");
  await new Promise<void>((resolveP, reject) => {
    const child = spawn(config.denoBin, ["task", "build:static"], {
      cwd: repoRoot,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolveP()
        : reject(new Error(`build:static exited ${code}`)),
    );
  });
};

const closeLogStream = (stream: WriteStream): Promise<void> => {
  if (stream.closed) return Promise.resolve();
  return new Promise<void>((done) => {
    stream.once("close", () => done());
    stream.end();
  });
};

const attemptAppServer = async (
  dbUrl: string,
  extraEnv: Record<string, string | undefined>,
): Promise<ServerAttemptResult> => {
  const port = pickPort();
  const logPath = join(artifactsRoot, `server-${port}.log`);
  const logStream = createWriteStream(logPath, { flags: "a" });

  log(`Starting app server on port ${port} (db ${dbUrl})…`);
  const child: ChildProcess = spawn(
    config.denoBin,
    [
      "run",
      "--allow-net",
      "--allow-env",
      "--allow-read",
      "--allow-write",
      "--allow-sys",
      "--allow-ffi",
      "src/index.ts",
    ],
    {
      cwd: repoRoot,
      env: {
        // Drop the error-reporting env (appServerEnv): the scenarios
        // deliberately cause real server errors (the Money fault, the SumUp
        // refusals, the price-change refund), and the app under test would
        // faithfully report each one — making a green run look like an
        // incident in ntfy or the bug catcher. The harness's own crash
        // report is the only one a run should send.
        ...appServerEnv(process.env),
        // The plan scenario publishes a built-site plan, which the write path
        // only accepts on a builder-enabled install. The sandbox stocks no
        // assignable sites, so the plan's post-payment assignment finds an
        // empty pool and warns the business email — the documented per-entry
        // continue the scenario asserts. Its canned assignment renewal pushes
        // run through the dry-run mode below.
        CAN_BUILD_SITES: "true",
        DB_ENCRYPTION_KEY: config.dbEncryptionKey,
        DB_URL: dbUrl,
        PORT: String(port),
        // A scenario can ask for more (the dry-run plan case sets
        // SITE_BUILD_DRY_RUN, whose app server answers the site-build
        // provider calls from canned bodies — the test-only mode documented
        // in the repository's env-vars).
        ...extraEnv,
      },
    },
  );
  child.stdout?.pipe(logStream);
  child.stderr?.pipe(logStream);

  const exitReason = watchChildExit(child, (code) => {
    warn(`app server exited with code ${code}`);
  });

  const stopProcess = stopChild(child);
  const stop = async (): Promise<void> => {
    await stopProcess();
    child.stdout?.destroy();
    child.stderr?.destroy();
    await closeLogStream(logStream);
  };

  const localBaseUrl = `http://127.0.0.1:${port}`;
  const ready = await waitForChildReady({
    exitReason,
    formatExit: (exited) => `App server ${exited} (see ${logPath})`,
    formatTimeout: () =>
      `App server did not become healthy within ${config.serverBootTimeoutMs}ms (see ${logPath})`,
    intervalMs: 500,
    probe: async (deadline) =>
      (await probeHealthUrl(localBaseUrl, deadline))
        ? { dbUrl, localBaseUrl, logPath, port, stop }
        : null,
    stop,
    timeoutMs: config.serverBootTimeoutMs,
  });
  if (!ready.ok) return ready;
  log(`App server is up at ${localBaseUrl} (log: ${logPath})`);
  return { ok: true, server: ready.value };
};

export const startAppServer = async (
  extraEnv: Record<string, string | undefined> = {},
  attempts = DEFAULT_BOOT_ATTEMPTS,
): Promise<AppServer> => {
  mkdirSync(artifactsRoot, { recursive: true });

  const dbDir = join(repoRoot, "e2e-payments", ".tmp");
  rmSync(dbDir, { force: true, recursive: true });
  mkdirSync(dbDir, { recursive: true });
  const dbUrl = `file:${join(dbDir, "e2e.db")}`;

  // single-assignment-ignore: tracks last boot failure across retries
  let lastReason = `App server did not become healthy within ${config.serverBootTimeoutMs}ms`;
  for (const attempt of attemptNumbers(attempts)) {
    const result = await attemptAppServer(dbUrl, extraEnv);
    if (result.ok) return result.server;
    lastReason = result.reason;
    if (attempt < attempts) {
      warn(`  ${lastReason}; retrying on a fresh port…`);
    }
  }
  throw new Error(lastReason);
};
