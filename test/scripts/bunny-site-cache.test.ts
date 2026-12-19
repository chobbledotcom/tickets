import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  configureSiteCache,
  readCacheTarget,
} from "#scripts/bunny-site-cache.ts";
import {
  expectedEdgeRules,
  expectedZoneSettings,
  installedZone,
} from "./cache-settings.ts";
import { answer } from "./preview/fake-bunny.ts";

const zonePath = "/pullzone/66";
const getZone = ["GET", zonePath, undefined];
const ok = { ok: true, value: undefined };

const provider = (body: unknown, status = 200) => {
  const fetchText = spy((_url: string, init: RequestInit) =>
    Promise.resolve(
      init.method === "GET" ? answer(status, body) : answer(204, ""),
    ),
  );
  return {
    calls: () =>
      fetchText.calls.map(({ args: [url, init] }) => [
        init.method,
        new URL(url).pathname,
        typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      ]),
    io: { accessKey: "test", fetchText },
  };
};

describe("existing Bunny site cache", () => {
  it("gets only the named script and returns its canonical CDN hostname", async () => {
    const bunny = provider({
      DefaultHostname: "https://SITE.bunny.run/",
      LinkedPullZones: [{ Id: 66 }],
    });
    expect(await readCacheTarget(bunny.io, 42)).toEqual({
      ok: true,
      value: { hostname: "site.b-cdn.net", zoneId: 66 },
    });
    expect(bunny.calls()).toEqual([["GET", "/compute/script/42", undefined]]);
  });

  for (const [reason, DefaultHostname, LinkedPullZones, error] of [
    [
      "a choice between linked zones",
      "site.bunny.run",
      [{ Id: 1 }, { Id: 66 }],
      "exactly one linked pull zone",
    ],
    [
      "a hostname outside the Bunny domain",
      "site.bunny.run.example.org",
      [{ Id: 66 }],
      "Script 42 did not return a Bunny default hostname.",
    ],
  ] as const) {
    it(`refuses ${reason}`, async () => {
      const bunny = provider({ DefaultHostname, LinkedPullZones });
      expect(await readCacheTarget(bunny.io, 42)).toEqual({
        error: expect.stringContaining(error),
        ok: false,
      });
      expect(bunny.calls()).toEqual([["GET", "/compute/script/42", undefined]]);
    });
  }

  for (const [status, error] of [
    [200, "Read cache rules returned an invalid response"],
    [500, "Read cache rules failed (500): No Bunny error message."],
  ] as const) {
    it(`does not disclose zone secrets in an invalid ${status} response`, async () => {
      const bunny = provider(
        { EdgeRules: [], ZoneSecurityKey: "sensitive" },
        status,
      );
      expect(await configureSiteCache(bunny.io, 66, "apply")).toEqual({
        canDeploy: false,
        error,
        ok: false,
        stage: "read",
      });
      expect(bunny.calls()).toEqual([getZone]);
    });
  }

  it("wires check, guard, and apply calls to the Bunny pull-zone endpoints", async () => {
    const rawZone = {
      ...expectedZoneSettings,
      AddHostHeader: false,
      CacheControlMaxAgeOverride: 0,
      CacheKeyHeaders: null,
      DisableCookies: true,
      EdgeRules: [],
      EnableHostnameVary: false,
      EnableSmartCache: true,
      IgnoreQueryStrings: true,
    };

    const checked = provider(rawZone);
    expect(await configureSiteCache(checked.io, 66, "check")).toEqual(ok);
    expect(checked.calls()).toEqual([getZone]);

    const guarded = provider(rawZone);
    expect(await configureSiteCache(guarded.io, 66, "guard")).toEqual(ok);
    expect(guarded.calls()).toEqual([
      getZone,
      ...expectedEdgeRules().map((rule) => [
        "POST",
        `${zonePath}/edgerules/addOrUpdate`,
        rule,
      ]),
      [
        "POST",
        zonePath,
        {
          AddHostHeader: true,
          CacheKeyHeaders: expectedZoneSettings.CacheKeyHeaders,
          DisableCookies: false,
          EnableHostnameVary: true,
          IgnoreQueryStrings: false,
        },
      ],
    ]);

    const applied = provider({
      ...installedZone,
      CacheControlMaxAgeOverride: 0,
      EnableSmartCache: true,
    });
    expect(await configureSiteCache(applied.io, 66, "apply")).toEqual(ok);
    expect(applied.calls()).toEqual([
      getZone,
      [
        "POST",
        zonePath,
        { CacheControlMaxAgeOverride: -1, EnableSmartCache: false },
      ],
    ]);
  });
});
