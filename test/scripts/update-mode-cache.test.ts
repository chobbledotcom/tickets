import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { runUpdateMode } from "#scripts/update-mode-lib.ts";
import {
  updateBuildTagMeta,
  updatePageMeta,
} from "#shared/update-page-markers.ts";
import {
  expectedEdgeRules,
  expectedZoneSettings,
  installedZone,
} from "./cache-settings.ts";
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
const REPAIR = "Run deno task cache:site with the script ID.";
const BLOCKED = `${REPAIR} Fix the cause and repeat the deploy.`;
const LOCKED = `UPDATE_IN_PROGRESS remains set. ${BLOCKED}`;

const end = (bunny: FakeBunny, log = spy()) =>
  runUpdateMode(["end", "1", SITE, TAG], {
    accessKey: "key",
    fetchText: (url, init) =>
      url === `${SITE}/read-only`
        ? Promise.resolve(
            answer(200, updatePageMeta("active") + updateBuildTagMeta(TAG)),
          )
        : bunny.fetchText(url, init),
    log,
  });

const begin = (bunny: FakeBunny, log = spy()) =>
  runUpdateMode(["begin", "1", SITE], {
    accessKey: "key",
    fetchText: (url, init) =>
      url === `${SITE}/read-only`
        ? Promise.resolve(answer(200, updatePageMeta("active")))
        : bunny.fetchText(url, init),
    log,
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
  secretId = 1,
): Promise<void> => {
  const start = bunny.calls.length;
  expect(await end(bunny)).toBe(0);
  expect(bunny.calls.slice(start)).toEqual([
    { body: undefined, method: "GET", path: "/compute/script/1" },
    { body: undefined, method: "GET", path: ZONE },
    { body: expectedZoneBody, method: "POST", path: ZONE },
    { body: undefined, method: "GET", path: SECRETS },
    { body: undefined, method: "DELETE", path: `${SECRETS}/${secretId}` },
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
    await expectExactError(
      begin(bunny),
      `Bunny forces an HTML cache lifetime. ${BLOCKED}`,
    );
    expect(bunny.writes()).toEqual([]);
  });

  it("blocks both phases if Bunny cannot report the cache settings", async () => {
    const bunny = fakeBunny({ fails: { [`GET ${ZONE}`]: 503 } });
    bunny.addScript("live");
    const reason = "Cannot read the Bunny cache settings.";
    await expectExactError(begin(bunny), `${reason} ${BLOCKED}`);
    await expectExactError(end(bunny), `${reason} ${LOCKED}`);
    expect(bunny.writes()).toEqual([]);
  });

  for (const [path, reason] of [
    [RULE, "Cannot save a Bunny cache rule."],
    [ZONE, "Cannot save the Bunny cache settings."],
  ] as const) {
    it(`warns on a rejected write to ${path} with the cache off`, async () => {
      const bunny = fakeBunny({ fails: { [`POST ${path}`]: 403 } });
      const script = bunny.addScript("live");
      const log = spy();
      expect(await begin(bunny, log)).toBe(0);
      expect(script.secrets.get("UPDATE_IN_PROGRESS")).toBe("1");
      expect(await end(bunny, log)).toBe(0);
      expect(script.secrets.has("UPDATE_IN_PROGRESS")).toBe(false);
      const warnings = log.calls
        .map(({ args }) => args[0])
        .filter((line) => line.startsWith("::warning::"));
      const warning = `::warning::${reason} The Bunny cache is off. ${REPAIR}`;
      expect(warnings).toEqual([warning, warning]);
      expect(bunny.settings.has(1001)).toBe(false);
    });
  }

  it("blocks missing privacy rules when Bunny can cache responses", async () => {
    const bunny = fakeBunny({
      cache: { CacheControlMaxAgeOverride: -1, EnableSmartCache: true },
      fails: { [`POST ${RULE}`]: 403 },
    });
    bunny.addScript("live");
    await expectExactError(
      begin(bunny),
      `Cannot save a Bunny cache rule. ${BLOCKED}`,
    );
    expect(bunny.writes().map(({ path }) => path)).toEqual([RULE]);
  });

  it("blocks a failed repair of an active rule despite a zero zone lifetime", async () => {
    const bunny = fakeBunny({ fails: { [`POST ${RULE}`]: 403 } });
    bunny.addScript("live");
    const [rule] = expectedEdgeRules();
    const override = {
      ...rule,
      ActionParameter1: "600",
      Guid: "custom",
      ReadOnly: false,
    };
    // single-assignment-ignore: Seed a manual override on the first rule.
    bunny.rules.set(1001, new Map([["custom", override]]));
    await expectExactError(
      begin(bunny),
      `Cannot save a Bunny cache rule. ${BLOCKED}`,
    );
    expect(bunny.writes().map(({ path }) => path)).toEqual([RULE]);
  });

  it("continues after a partial install that leaves no active override", async () => {
    const bunny = fakeBunny({ fails: { [`POST ${RULE}`]: 403 } });
    const script = bunny.addScript("live", ["UPDATE_IN_PROGRESS"]);
    const rules = installedZone.EdgeRules.filter((_, index) => index !== 1);
    const partial = new Map(rules.map((rule) => [rule.Guid, rule]));
    // single-assignment-ignore: Seed all but the second rule.
    bunny.rules.set(1001, partial);
    expect(await end(bunny)).toBe(0);
    expect(script.secrets.has("UPDATE_IN_PROGRESS")).toBe(false);
    expect(bunny.writes().map(({ path }) => path)).toEqual([
      RULE,
      `${SECRETS}/1`,
    ]);
  });

  it("blocks a forced browser lifetime when the edge cache is off", async () => {
    const bunny = fakeBunny({ fails: { [`POST ${ZONE}`]: 403 } });
    bunny.addScript("live");
    // single-assignment-ignore: Seed a browser cache override.
    bunny.settings.set(1001, { CacheControlPublicMaxAgeOverride: 60 });
    await expectExactError(
      begin(bunny),
      `Cannot save the Bunny cache settings. ${BLOCKED}`,
    );
    expect(bunny.calls.at(-1)?.path).toBe(ZONE);
  });

  it("lifts the flag if only activation fails and retries on the next deploy", async () => {
    const fails: Record<string, number> = {};
    const bunny = fakeBunny({
      cache: { CacheControlMaxAgeOverride: -1, EnableSmartCache: true },
      fails,
    });
    const script = bunny.addScript("live");
    expect(await begin(bunny)).toBe(0);
    // single-assignment-ignore: Reject only the activation request.
    fails[`POST ${ZONE}`] = 403;
    const log = spy();
    expect(await end(bunny, log)).toBe(0);
    expect(log.calls.map(({ args }) => args[0])).toContain(
      `::warning::Cannot activate the Bunny cache. The privacy rules are in place. ${REPAIR}`,
    );
    expect(script.secrets.has("UPDATE_IN_PROGRESS")).toBe(false);
    // single-assignment-ignore: Restore access for the next deploy.
    delete fails[`POST ${ZONE}`];
    expect(await begin(bunny)).toBe(0);
    await expectEndApplied(bunny, { EnableSmartCache: false }, 2);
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
    const bunny = fakeBunny({
      cache: { CacheControlMaxAgeOverride: -1, EnableSmartCache: false },
      fails,
    });
    bunny.addScript("live", ["UPDATE_IN_PROGRESS"]);
    await expectExactError(
      end(bunny),
      `Cannot save the Bunny cache settings. ${LOCKED}`,
    );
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
