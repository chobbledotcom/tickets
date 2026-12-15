import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { runSiteCache } from "#scripts/site-cache-lib.ts";
import { type FakeBunnyOptions, fakeBunny } from "./preview/fake-bunny.ts";

const HOST = "site-2.b-cdn.net";
const APPLY = ["2", "--apply", HOST];
const SCRIPT = "GET /compute/script/2";
const ZONE = "GET /pullzone/1002";
const RULE = "POST /pullzone/1002/edgerules/addOrUpdate";
const SETTINGS = "POST /pullzone/1002";

const command = async (
  args: string[],
  options: FakeBunnyOptions = {},
  apiKey = "test-key",
) => {
  const bunny = fakeBunny(options);
  bunny.addScript("unrelated");
  bunny.addScript("target");
  const stdout = spy();
  const stderr = spy();
  const code = await runSiteCache({
    args,
    fetchText: bunny.fetchText,
    getEnv: (name) => (name === "BUNNY_API_KEY" ? apiKey : undefined),
    stderr,
    stdout,
  });
  return {
    calls: bunny.calls.map(({ method, path }) => `${method} ${path}`),
    code,
    stderr: stderr.calls.map(({ args: [line] }) => line),
    stdout: stdout.calls.map(({ args: [line] }) => line),
  };
};

describe("cache:site", () => {
  it("reads one site and prints its apply command", async () => {
    const result = await command(["2"]);
    expect(result.code).toBe(0);
    expect(result.calls).toEqual([SCRIPT, ZONE]);
    expect(result.stdout).toContain(
      `Target: ${HOST} (script 2, pull zone 1002).`,
    );
    expect(result.stdout).toContain("Dry run. No changes made.");
    expect(result.stdout).toContain(`deno task cache:site 2 --apply ${HOST}`);
  });

  for (const [mode, args] of [
    ["dry run", ["2"]],
    ["apply", APPLY],
  ] as const) {
    it(`stops ${mode} before any write when the zone forces HTML into the cache`, async () => {
      const result = await command([...args], {
        cache: { CacheControlMaxAgeOverride: 3600, EnableSmartCache: false },
      });
      expect(result.code).toBe(1);
      expect(result.calls).toEqual([SCRIPT, ZONE]);
      expect(result.stdout).toEqual([
        `Target: ${HOST} (script 2, pull zone 1002).`,
        ...(mode === "dry run" ? ["Dry run. No changes made."] : []),
      ]);
      expect(result.stderr).toEqual([
        'Pull zone 1002 forces an HTML cache lifetime of 3600 seconds. Before you deploy, disable caching in Bunny. Set Cache expiration time to "Override: do not cache". Clear old cache entries. Then repeat the dry run.',
      ]);
    });
  }

  for (const host of [
    "site-1.b-cdn.net",
    "site-2.bunny.run",
    HOST.toUpperCase(),
    `https://${HOST}`,
  ]) {
    it(`refuses to change the zone with the confirmation ${host}`, async () => {
      const result = await command(["2", "--apply", host]);
      expect(result.code).toBe(1);
      expect(result.calls).toEqual([SCRIPT]);
      expect(result.stderr).toEqual([
        `Hostname does not match. Use the exact hostname: ${HOST}`,
      ]);
    });
  }

  it("writes the policy only to the confirmed pull zone", async () => {
    const result = await command(APPLY);
    expect(result.code).toBe(0);
    expect(result.calls).toEqual([
      SCRIPT,
      ZONE,
      RULE,
      RULE,
      RULE,
      RULE,
      RULE,
      RULE,
      SETTINGS,
    ]);
    expect(result.stdout).toEqual([
      `Target: ${HOST} (script 2, pull zone 1002).`,
      "Applied the public-page cache policy.",
    ]);
  });

  it("rejects invalid arguments before it calls Bunny", async () => {
    const invalid = [
      [],
      ["0"],
      ["-1"],
      ["1.0"],
      ["1e2"],
      ["+2"],
      ["02"],
      ["2x"],
      [" 2"],
      ["9007199254740992"],
      ["2", HOST],
      ["--apply", HOST, "2"],
      ["2", "--apply"],
      ["2", "--apply", ""],
      ["2", "--apply", "--apply"],
      ["2", "--force", HOST],
      [...APPLY, "extra"],
    ];
    for (const args of invalid) {
      const result = await command(args);
      expect(result.code).toBe(1);
      expect(result.calls).toEqual([]);
      expect(result.stderr).toEqual([
        "Usage: deno task cache:site <script-id> [--apply <reported-hostname>]",
      ]);
    }
  });

  it("asks for an account key before any Bunny request", async () => {
    const result = await command(APPLY, {}, "");
    expect(result.code).toBe(1);
    expect(result.calls).toEqual([]);
    expect(result.stderr).toEqual([
      "BUNNY_ACCESS_KEY is required (BUNNY_API_KEY also works).",
    ]);
  });

  for (const [step, args, calls, stdout] of [
    [SCRIPT, APPLY, [SCRIPT], []],
    [
      ZONE,
      ["2"],
      [SCRIPT, ZONE],
      [
        `Target: ${HOST} (script 2, pull zone 1002).`,
        "Dry run. No changes made.",
      ],
    ],
    [
      RULE,
      APPLY,
      [SCRIPT, ZONE, RULE],
      [`Target: ${HOST} (script 2, pull zone 1002).`],
    ],
    [
      SETTINGS,
      APPLY,
      [SCRIPT, ZONE, RULE, RULE, RULE, RULE, RULE, RULE, SETTINGS],
      [`Target: ${HOST} (script 2, pull zone 1002).`],
    ],
  ] as const) {
    it(`stops on a provider failure at ${step}`, async () => {
      const result = await command([...args], { fails: { [step]: 403 } });
      expect(result.code).toBe(1);
      expect(result.calls).toEqual([...calls]);
      expect(result.stderr).toEqual([expect.stringContaining("(403): boom")]);
      expect(result.stdout).toEqual([...stdout]);
    });
  }
});
