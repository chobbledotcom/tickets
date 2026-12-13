import type { ResultSet } from "@libsql/client";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { ensureBuiltSiteSchedulerKey } from "#db/built-site-scheduler.ts";
import {
  findBuiltSiteById,
  insertBuiltSite,
  updateBuiltSite,
} from "#db/built-sites.ts";
import { getDb } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import { bunnyHostingProvider } from "#shared/bunny-cdn.ts";
import { provisionSiteScheduler } from "#shared/site-scheduler.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { restoreStubsAfterEach } from "#test-utils/mocks.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";
import {
  insertScheduledTestSite,
  stubBunnySchedulerSecrets,
} from "#test-utils/scheduled.ts";

const readsBuiltSites = (statement: SqlStatement): boolean =>
  statement.sql.includes("FROM built_sites");

/** The result that a replica read of the site gives now. A primary read goes
 *  through a batch, so a replica read is the one plain execute. */
const captureReplicaSiteRead = async (siteId: number): Promise<ResultSet> => {
  const real = getDb();
  const captured: ResultSet[] = [];
  const keepResult = async (statement: SqlStatement): Promise<ResultSet> => {
    const result = await real.execute(statement);
    captured.push(result);
    return result;
  };
  const restore = wrapDbClient({
    batch: () => {},
    execute: (statement) =>
      readsBuiltSites(statement) ? keepResult(statement) : null,
  });
  await findBuiltSiteById(siteId).finally(restore);
  const [result] = captured;
  if (result === undefined) throw new Error("No replica read of the site");
  return result;
};

/** Give every later replica read of a site the stale result, as a lagging
 *  replica does. Returns the restore function. */
const serveReplicaSiteReads = (stale: ResultSet): (() => void) =>
  wrapDbClient({
    batch: () => {},
    execute: (statement) =>
      readsBuiltSites(statement) ? Promise.resolve(stale) : null,
  });

describeWithEnv(
  "built-site scheduler provisioning",
  { db: true, env: { BUNNY_API_KEY: "test-key" } },
  () => {
    const stubs: { restore(): void }[] = [];
    restoreStubsAfterEach(stubs);

    const site = () => insertScheduledTestSite(null);
    it("refuses to replace a live primary key with no encrypted parent copy", async () => {
      const child = await site();
      stubs.push(
        stub(bunnyHostingProvider, "getSecretNames", () =>
          Promise.resolve({ ok: true, value: ["SCHEDULED_TASK_KEY"] }),
        ),
      );

      const result = await provisionSiteScheduler(child.id);

      expect(result).toEqual({
        error: {
          apiRule:
            "The child already has a scheduled task key that this site cannot read.",
          code: "already_set",
          param: "",
        },
        ok: false,
      });
      expect((await findBuiltSiteById(child.id))?.scheduledTaskKey).toBeNull();
    });

    it("fails loudly when the child record does not exist", async () => {
      await expect(provisionSiteScheduler(999_999)).rejects.toThrow(
        "Built site not found",
      );
    });

    it("reuses the primary key when a replica read is stale", async () => {
      const child = await site();
      const staleRead = await captureReplicaSiteRead(child.id);
      const key = await ensureBuiltSiteSchedulerKey(child.id);
      const pushed: string[] = [];
      stubs.push(
        { restore: serveReplicaSiteReads(staleRead) },
        stub(bunnyHostingProvider, "getSecretNames", () =>
          Promise.resolve({ ok: true, value: ["SCHEDULED_TASK_KEY"] }),
        ),
        stub(bunnyHostingProvider, "setSecrets", (_hostingId, secrets) => {
          pushed.push(secrets[0]![1]);
          return Promise.resolve({ ok: true, value: undefined });
        }),
      );
      using _fetch = stubFetch(new Response(null, { status: 204 }));

      expect(await provisionSiteScheduler(child.id)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(pushed).toEqual([key]);
    });

    it("requires provider access before provisioning", async () => {
      const child = await insertScheduledTestSite(null);
      await updateBuiltSite(child.id, () => ({ hostingId: "" }));

      expect(await provisionSiteScheduler(child.id)).toEqual({
        error:
          "This site has no hosting ID, so its scheduled task key cannot be set.",
        ok: false,
      });
    });

    it("surfaces a provider secret-list failure", async () => {
      const child = await site();
      stubs.push(
        stub(bunnyHostingProvider, "getSecretNames", () =>
          Promise.resolve({ error: "cannot list", ok: false }),
        ),
      );

      expect(await provisionSiteScheduler(child.id)).toEqual({
        error: "cannot list",
        ok: false,
      });
    });

    it("retains one active key when provider setup fails", async () => {
      const child = await site();
      stubBunnySchedulerSecrets(stubs, [], { error: "host down", ok: false });

      expect((await provisionSiteScheduler(child.id)).ok).toBe(false);
      const first = (await findBuiltSiteById(child.id))?.scheduledTaskKey;
      expect((await provisionSiteScheduler(child.id)).ok).toBe(false);
      expect((await findBuiltSiteById(child.id))?.scheduledTaskKey).toBe(first);
    });

    it("requires an empty 204 from the live child", async () => {
      const child = await site();
      stubBunnySchedulerSecrets(stubs, [], { ok: true });
      using fetchStub = stubFetch(new Response(null, { status: 200 }));

      const result = await provisionSiteScheduler(child.id);

      expect(result).toEqual({
        error: {
          apiRule: "The child did not accept the scheduled task key.",
          code: "not_accepted",
          param: "",
        },
        ok: false,
      });
      const [url, init] = fetchStub.calls[0]!.args as [string, RequestInit];
      expect(url).toBe("https://child.example.test/scheduled");
      expect(init.method).toBe("POST");
      expect(init.redirect).toBe("manual");
      expect(new Headers(init.headers).get("authorization")).toMatch(
        /^Bearer [A-Za-z0-9_-]{43}$/,
      );
    });

    it("reports a failed live verification request", async () => {
      const child = await site();
      stubBunnySchedulerSecrets(stubs, [], { ok: true });
      using _fetch = stubFetch(new Error("network down"));

      expect(await provisionSiteScheduler(child.id)).toEqual({
        error: {
          apiRule: "The child could not verify the scheduled task key.",
          code: "not_verified",
          param: "",
        },
        ok: false,
      });
    });

    /** Provision the scheduler for a child stored at `siteUrl`, succeed at the
     * live check, and name the URL the verification request went to. */
    const expectVerifiedFetchUrl = async (siteUrl: string): Promise<string> => {
      const child = await insertBuiltSite(
        "Child",
        siteUrl,
        "",
        "",
        false,
        "42",
      );
      stubBunnySchedulerSecrets(stubs, [], { ok: true });
      using fetchStub = stubFetch(new Response(null, { status: 204 }));

      expect((await provisionSiteScheduler(child.id)).ok).toBe(true);
      return String(fetchStub.calls[0]!.args[0]);
    };

    it("verifies only the child origin when its URL includes a path", async () => {
      expect(
        await expectVerifiedFetchUrl("HTTPS://child.example.test/unsafe/path"),
      ).toBe("https://child.example.test/scheduled");
    });

    it("verifies a bunny.run child at its stable b-cdn.net address", async () => {
      expect(await expectVerifiedFetchUrl("child.bunny.run")).toBe(
        "https://child.b-cdn.net/scheduled",
      );
    });
  },
);
