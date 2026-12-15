import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { runUpdateMode } from "#scripts/update-mode-lib.ts";
import {
  updateBuildTagMeta,
  updatePageMeta,
} from "#shared/update-page-markers.ts";
import { expectedEdgeRules, expectedZoneSettings } from "./cache-settings.ts";
import { answer, type FakeBunny, fakeBunny } from "./preview/fake-bunny.ts";

const SITE = "https://site-1.b-cdn.net";
const TAG = "v2099-01-01-120000";
const ZONE = "/pullzone/1001";
const RULE = `${ZONE}/edgerules/addOrUpdate`;
const SECRETS = "/compute/script/1/secrets";
const BEGIN_IDENTIFY_ERROR =
  "Cannot identify the linked Bunny pull zone. Check the script in Bunny.";
const END_IDENTIFY_ERROR =
  "Cannot identify the linked Bunny pull zone. UPDATE_IN_PROGRESS remains set. Check the script in Bunny and repeat the deploy.";
const BEGIN_POLICY_ERROR =
  "Cannot confirm the Bunny cache policy. Run deno task cache:site with the script ID. Fix the cause and repeat the deploy.";
const END_POLICY_ERROR =
  "Cannot apply the Bunny cache policy. UPDATE_IN_PROGRESS remains set. Run deno task cache:site with the script ID. Fix the cause and repeat the deploy.";

const end = (bunny: FakeBunny) =>
  runUpdateMode(["end", "1", SITE, TAG], {
    accessKey: "key",
    fetchText: (url, init) =>
      url === `${SITE}/read-only`
        ? Promise.resolve(
            answer(200, updatePageMeta("active") + updateBuildTagMeta(TAG)),
          )
        : bunny.fetchText(url, init),
    log: () => {},
  });

const begin = (bunny: FakeBunny) =>
  runUpdateMode(["begin", "1", SITE], {
    accessKey: "key",
    fetchText: (url, init) =>
      url === `${SITE}/read-only`
        ? Promise.resolve(answer(200, updatePageMeta("active")))
        : bunny.fetchText(url, init),
    log: () => {},
    sleep: () => Promise.resolve(),
  });

const expectExactError = async (
  work: Promise<unknown>,
  expected: string,
): Promise<void> => {
  const caught = await work.catch((error: unknown) => error);
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toBe(expected);
};

const expectEndApplied = async (
  bunny: FakeBunny,
  expectedZoneBody: Record<string, unknown>,
): Promise<void> => {
  const start = bunny.calls.length;
  expect(await end(bunny)).toBe(0);
  expect(bunny.calls.slice(start)).toEqual([
    { body: undefined, method: "GET", path: "/compute/script/1" },
    { body: undefined, method: "GET", path: ZONE },
    { body: expectedZoneBody, method: "POST", path: ZONE },
    { body: undefined, method: "GET", path: SECRETS },
    { body: undefined, method: "DELETE", path: `${SECRETS}/1` },
  ]);
  expect(bunny.scripts.get(1)?.secrets.has("UPDATE_IN_PROGRESS")).toBe(false);
};

describe("Bunny cache policy during a site upgrade", () => {
  it("does not write and redacts provider details if Bunny cannot identify the script", async () => {
    const bunny = fakeBunny();
    await expectExactError(begin(bunny), BEGIN_IDENTIFY_ERROR);
    await expectExactError(end(bunny), END_IDENTIFY_ERROR);
    expect(bunny.writes()).toEqual([]);
  });

  for (const id of ["", "1.0", "9007199254740992"]) {
    it(`rejects the ambiguous script ID '${id}' before any request`, async () => {
      const bunny = fakeBunny();
      const code = await runUpdateMode(["begin", id, SITE], {
        accessKey: "key",
        fetchText: bunny.fetchText,
        log: () => {},
      });
      expect(code).toBe(1);
      expect(bunny.calls).toEqual([]);
    });
  }

  it("rejects a forced HTML lifetime before it puts the site into update mode", async () => {
    const bunny = fakeBunny({
      cache: { CacheControlMaxAgeOverride: 600, EnableSmartCache: false },
    });
    bunny.addScript("live");
    await expectExactError(begin(bunny), BEGIN_POLICY_ERROR);
    expect(bunny.writes()).toEqual([]);
  });

  it("installs privacy guards on begin without enabling HTML caching before end", async () => {
    const bunny = fakeBunny({
      cache: { CacheControlMaxAgeOverride: 0, EnableSmartCache: true },
    });
    bunny.addScript("live");
    expect(await begin(bunny)).toBe(0);
    expect(bunny.rules.get(1001)?.size).toBe(6);
    expect(bunny.settings.get(1001)).toEqual({
      AddHostHeader: true,
      CacheKeyHeaders: expectedZoneSettings.CacheKeyHeaders,
      DisableCookies: false,
      EnableHostnameVary: true,
      IgnoreQueryStrings: false,
    });
    expect(bunny.scripts.get(1)?.secrets.get("UPDATE_IN_PROGRESS")).toBe("1");

    await expectEndApplied(bunny, {
      CacheControlMaxAgeOverride: -1,
      EnableSmartCache: false,
    });
  });

  it("leaves the flag in place on end failure and retries only unfinished writes", async () => {
    const fails: Record<string, number> = { [`POST ${ZONE}`]: 403 };
    const bunny = fakeBunny({ fails });
    bunny.addScript("live", ["UPDATE_IN_PROGRESS"]);
    await expectExactError(end(bunny), END_POLICY_ERROR);
    expect(bunny.writes().map(({ path }) => path)).toEqual([
      RULE,
      RULE,
      RULE,
      RULE,
      RULE,
      RULE,
      ZONE,
    ]);
    expect(bunny.calls.at(-1)?.path).toBe(ZONE);
    expect(bunny.scripts.get(1)?.secrets.has("UPDATE_IN_PROGRESS")).toBe(true);

    // single-assignment-ignore: Bunny accepts the retry after the operator restores access.
    delete fails[`POST ${ZONE}`];
    await expectEndApplied(bunny, {
      AddHostHeader: true,
      CacheControlMaxAgeOverride: -1,
      CacheKeyHeaders: expectedZoneSettings.CacheKeyHeaders,
      DisableCookies: false,
      EnableHostnameVary: true,
      IgnoreQueryStrings: false,
    });
    expect(
      [...(bunny.rules.get(1001)?.values() ?? [])].map(
        ({ Guid: _g, ReadOnly: _r, ...rule }) => rule,
      ),
    ).toEqual(expectedEdgeRules());

    const replay = bunny.writes();
    expect(await end(bunny)).toBe(0);
    expect(bunny.writes()).toEqual(replay);
  });
});
