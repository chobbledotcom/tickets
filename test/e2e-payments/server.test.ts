/** Direct tests for app server early-exit detection and port-retry behavior. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { startAppServer } from "#e2e/server.ts";
import { tempFile } from "#test-utils/files.ts";
import { withFakeHarnessBin } from "./fake-bin.ts";

/** Run one test with overridden deno binary and boot timeout, restoring after. */
const withFakeDeno = (
  scriptBody: string,
  timeoutMs: number,
  run: () => Promise<void>,
): Promise<void> =>
  withFakeHarnessBin(
    "fake-deno-",
    scriptBody,
    (binPath) => ({ denoBin: binPath, serverBootTimeoutMs: timeoutMs }),
    run,
  );

describe("startAppServer", () => {
  it("aborts immediately when the server child exits early", async () => {
    await withFakeDeno(
      '#!/bin/sh\necho "AddrInUse: Address already in use" >&2\nexit 1\n',
      30_000,
      async () => {
        const startedAt = Date.now();
        await expect(startAppServer({}, 1)).rejects.toThrow(
          /App server exited \(code=1/,
        );
        expect(Date.now() - startedAt).toBeLessThan(5_000);
      },
    );
  });

  it("retries on a fresh port when the first boot attempt exits early", async () => {
    using marker = tempFile({ prefix: "fake-deno-attempt-" });
    await Deno.remove(marker.path);
    using healthScript = tempFile({
      prefix: "fake-health-server-",
      suffix: ".ts",
    });
    await Deno.writeTextFile(
      healthScript.path,
      'Deno.serve({ port: Number(Deno.env.get("PORT")) }, () => new Response("ok"));\n',
    );
    const realDeno = Deno.execPath();

    await withFakeDeno(
      [
        "#!/bin/sh",
        `if [ ! -f "${marker.path}" ]; then`,
        `  echo "$PORT" > "${marker.path}"`,
        '  echo "AddrInUse: Address already in use" >&2',
        "  exit 1",
        "fi",
        `exec "${realDeno}" run --allow-net --allow-env "${healthScript.path}"`,
        "",
      ].join("\n"),
      15_000,
      async () => {
        const server = await startAppServer({}, 2);
        try {
          const failedPort = Number(
            (await Deno.readTextFile(marker.path)).trim(),
          );
          expect(server.port).toBeGreaterThanOrEqual(19_000);
          expect(server.port).toBeLessThan(30_000);
          expect(server.port).not.toBe(failedPort);
          const res = await fetch(`${server.localBaseUrl}/health`);
          expect(res.status).toBe(200);
          expect(await res.text()).toBe("ok");
        } finally {
          await server.stop();
        }
      },
    );
  });
});
