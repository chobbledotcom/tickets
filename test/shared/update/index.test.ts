import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { execute, getDb, queryAll, queryOne } from "#db/client.ts";
import { sql, sqlList } from "#db/sql.ts";
import {
  getSubrequestUsage,
  runWithSubrequestBudget,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";
import {
  fetchLatestRelease,
  readRecordedScriptCommit,
  recordScriptVersion,
  setBuildCommitForTest,
  setBuildTimestampForTest,
} from "#shared/update/index.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  MOCK_RELEASE,
  stubFetch,
  stubReleaseFetch,
} from "#test-utils/fetch-stub.ts";

describe("fetchLatestRelease", () => {
  it("requests the latest tickets release from GitHub", async () => {
    using fetchStub = stubReleaseFetch();

    await fetchLatestRelease();

    expect(fetchStub.calls[0]!.args[0]).toBe(
      "https://api.github.com/repos/chobbledotcom/tickets/releases/latest",
    );
    const init = fetchStub.calls[0]!.args[1];
    expect(new Headers(init?.headers).get("Accept")).toBe(
      "application/vnd.github.v3+json",
    );
  });

  it("returns the script URL", async () => {
    using _fetch = stubReleaseFetch();

    expect(await fetchLatestRelease()).toBe(
      "https://github.com/chobbledotcom/tickets/releases/download/v2099-01-01-120000/bunny-script.ts",
    );
  });

  it("preserves an empty matching asset URL", async () => {
    using _fetch = stubFetch(
      new Response(
        JSON.stringify({
          ...MOCK_RELEASE,
          assets: [{ browser_download_url: "", name: "bunny-script.ts" }],
        }),
      ),
    );

    expect(await fetchLatestRelease()).toBe("");
  });

  it("returns null for a release without a script", async () => {
    using _fetch = stubFetch(new Response(JSON.stringify({ assets: [] })));
    expect(await fetchLatestRelease()).toBeNull();
  });

  it("throws the GitHub status when the release lookup fails", async () => {
    using _fetch = stubFetch(
      new Response(JSON.stringify(MOCK_RELEASE), { status: 503 }),
    );

    await expect(fetchLatestRelease()).rejects.toThrow(
      "GitHub API returned 503",
    );
  });

  it("names a blocked GitHub release lookup", async () => {
    await expect(
      runWithSubrequestBudget(() =>
        withSubrequestAllowance(
          { database: 50, external: 0, total: 0 },
          fetchLatestRelease,
        ),
      ),
    ).rejects.toThrow("Blocked external operation: GitHub release lookup");
  });
});

describeWithEnv("recordScriptVersion", { db: true }, () => {
  const commitKey = "current_script_commit";
  const CURRENT_SCRIPT_VERSION_KEY = "current_script_version";
  const markerKeys = [commitKey, CURRENT_SCRIPT_VERSION_KEY];
  const clearMarkers = (): Promise<unknown> =>
    execute(sql`DELETE FROM settings WHERE key IN (${sqlList(markerKeys)})`);
  const markerRows = (): Promise<{ key: string; value: string }[]> =>
    queryAll<{ key: string; value: string }>(
      sql`SELECT key, value FROM settings WHERE key IN (${sqlList(markerKeys)}) ORDER BY key`,
    );

  afterEach(() => {
    setBuildTimestampForTest(null);
    setBuildCommitForTest(null);
  });

  it("stores the commit under its stable plaintext key", async () => {
    setBuildCommitForTest("abc123def4567890");
    await recordScriptVersion();

    expect(
      await queryOne<{ value: string }>(
        sql`SELECT value FROM settings WHERE key = 'current_script_commit'`,
      ),
    ).toEqual({ value: "abc123def4567890" });
  });

  it("keeps the previous commit when the write budget runs out and records the next boot", async () => {
    setBuildCommitForTest("abc123def4567890");
    await recordScriptVersion();
    setBuildCommitForTest("def456abc1237890");
    await runWithSubrequestBudget(() =>
      withSubrequestAllowance(
        { database: 1, external: 0, total: 1 },
        recordScriptVersion,
      ),
    );
    expect(await readRecordedScriptCommit()).toBe("abc123def4567890");

    await recordScriptVersion();
    expect(await readRecordedScriptCommit()).toBe("def456abc1237890");
  });

  it("does not create an empty commit marker for a version-only build", async () => {
    setBuildTimestampForTest("2026-06-19T12:00:00Z");
    setBuildCommitForTest("");
    await recordScriptVersion();

    expect(
      await queryOne<{ value: string }>(
        sql`SELECT value FROM settings WHERE key = 'current_script_commit'`,
      ),
    ).toBeNull();
  });

  it("reads the restored commit from the primary", async () => {
    setBuildCommitForTest("abc123def4567890");
    await recordScriptVersion();
    const client = getDb();
    const originalBatch = client.batch.bind(client);
    const modes: unknown[] = [];
    {
      using _batchStub = stub(client, "batch", ((statements, mode) => {
        modes.push(mode);
        return originalBatch(statements, mode);
      }) as typeof client.batch);

      expect(await readRecordedScriptCommit()).toBe("abc123def4567890");
    }
    expect(modes).toEqual(["write"]);
  });

  it("stores the exact rows for each available build marker", async () => {
    await clearMarkers();
    setBuildTimestampForTest("");
    setBuildCommitForTest("");
    await runWithSubrequestBudget(async () => {
      await recordScriptVersion();
      expect(getSubrequestUsage()).toEqual({
        database: 0,
        external: 0,
        total: 0,
      });
    });
    expect(await readRecordedScriptCommit()).toBe("");

    setBuildTimestampForTest("2026-06-19T12:00:00Z");
    await recordScriptVersion();
    expect(await markerRows()).toEqual([
      {
        key: CURRENT_SCRIPT_VERSION_KEY,
        value: "2026-06-19T12:00:00Z",
      },
    ]);

    await clearMarkers();
    setBuildTimestampForTest("");
    setBuildCommitForTest("abc123def4567890");
    await recordScriptVersion();
    expect(await markerRows()).toEqual([
      { key: commitKey, value: "abc123def4567890" },
    ]);

    await clearMarkers();
    await execute(
      sql`INSERT INTO settings (key, value) VALUES (${commitKey}, ${"stale-commit"})`,
    );
    setBuildTimestampForTest("2026-06-20T00:00:00Z");
    setBuildCommitForTest("");
    await recordScriptVersion();
    expect(await markerRows()).toEqual([
      { key: commitKey, value: "" },
      {
        key: CURRENT_SCRIPT_VERSION_KEY,
        value: "2026-06-20T00:00:00Z",
      },
    ]);
  });
});
