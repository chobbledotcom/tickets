import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  configureSiteCache,
  readCacheTarget,
} from "#scripts/bunny-site-cache.ts";
import { expectedZoneSettings } from "./cache-settings.ts";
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

const scriptRule = {
  ActionType: 21,
  Description: "Linked script",
  Enabled: true,
  ExtraActions: null,
  Guid: "link",
  OrderIndex: 0,
  ReadOnly: true,
};
const bypass = "Tickets: bypass private requests";
const existing = {
  ...scriptRule,
  ActionType: 3,
  Description: bypass,
  Guid: "original",
  OrderIndex: -30,
  ReadOnly: false,
};
const zoneWith = (...EdgeRules: object[]) => ({
  CacheControlMaxAgeOverride: -1,
  CacheControlPublicMaxAgeOverride: 600,
  CacheKeyHeaders: "X-Theme, ACCEPT-LANGUAGE, x-theme",
  EdgeRules,
  EnableSmartCache: false,
});

const privateRequests = [
  ...["Cookie", "Authorization", "Proxy-Authorization"].map((Parameter1) => ({
    Parameter1,
    PatternMatches: ["*"],
    PatternMatchingType: 0,
    Type: 1,
  })),
  { PatternMatches: ["GET"], PatternMatchingType: 2, Type: 9 },
];
const privateResponses = [
  {
    Parameter1: "X-Tickets-Origin-Cache",
    PatternMatches: ["*public*"],
    PatternMatchingType: 2,
    Type: 2,
  },
  {
    Parameter1: "Set-Cookie",
    PatternMatches: ["*"],
    PatternMatchingType: 0,
    Type: 2,
  },
];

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

  it("reads the rules without writes in a dry run", async () => {
    const bunny = provider(zoneWith(scriptRule, existing));
    expect(await configureSiteCache(bunny.io, 66, false)).toEqual(ok);
    expect(bunny.calls()).toEqual([getZone]);
  });

  for (const [rule, label] of [
    [
      {
        ...scriptRule,
        ActionType: 10,
        Description: null,
        Guid: null,
        ReadOnly: false,
      },
      "unnamed rule",
    ],
    [{ ...scriptRule, ActionType: 10 }, "Linked script"],
    [{ ...scriptRule, ExtraActions: [{ ActionType: 5 }] }, "Linked script"],
    [{ ...scriptRule, ReadOnly: false }, "Linked script"],
  ] as const) {
    it(`refuses an unmanaged active rule before any write: ${JSON.stringify(rule)}`, async () => {
      for (const apply of [false, true]) {
        const bunny = provider(zoneWith(existing, rule));
        expect(await configureSiteCache(bunny.io, 66, apply)).toEqual({
          error: expect.stringContaining(`active rule "${label}"`),
          ok: false,
        });
        expect(bunny.calls()).toEqual([getZone]);
      }
    });
  }

  it("does not guess which duplicate rule to update", async () => {
    const bunny = provider(
      zoneWith(existing, { ...existing, Guid: "duplicate" }),
    );
    expect(await configureSiteCache(bunny.io, 66, true)).toEqual({
      error: expect.stringContaining(bypass),
      ok: false,
    });
    expect(bunny.calls()).toEqual([getZone]);
  });

  for (const [reason, zone, error] of [
    [
      "an absent cache lifetime",
      { ...zoneWith(), CacheControlMaxAgeOverride: undefined },
      "Read cache rules returned an invalid response",
    ],
    [
      "an absent Smart Cache setting",
      { ...zoneWith(), EnableSmartCache: undefined },
      "Read cache rules returned an invalid response",
    ],
    [
      "an unknown cache lifetime",
      { ...zoneWith(), CacheControlMaxAgeOverride: -2 },
      "Read cache rules returned an invalid response",
    ],
    [
      "a disabled rule at a reserved position",
      zoneWith({
        ...scriptRule,
        Description: null,
        Enabled: false,
        Guid: "custom-id",
        OrderIndex: -30,
        ReadOnly: false,
      }),
      'rule "custom-id" uses cache rule position -30',
    ],
    [
      "an invalid existing cache key header",
      { ...zoneWith(existing), CacheKeyHeaders: "Accept-Language,X Theme" },
      "Pull zone 66 has an invalid cache key header.",
    ],
  ] as const) {
    it(`refuses ${reason} before any write`, async () => {
      const bunny = provider(zone);
      expect(await configureSiteCache(bunny.io, 66, true)).toEqual({
        error: expect.stringContaining(error),
        ok: false,
      });
      expect(bunny.calls()).toEqual([getZone]);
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
      expect(await configureSiteCache(bunny.io, 66, true)).toEqual({
        error,
        ok: false,
      });
      expect(bunny.calls()).toEqual([getZone]);
    });
  }

  it("repairs the existing rule and creates missing guards before it changes the cache key", async () => {
    const disabled = {
      ...scriptRule,
      ActionType: 10,
      Enabled: false,
      OrderIndex: 1,
      ReadOnly: false,
    };
    const bunny = provider(zoneWith(scriptRule, disabled, existing));
    expect(await configureSiteCache(bunny.io, 66, true)).toEqual(ok);

    const save = (fields: Record<string, unknown>) => [
      "POST",
      `${zonePath}/edgerules/addOrUpdate`,
      expect.objectContaining(fields),
    ];
    const ttl = {
      ActionParameter1: "0",
      ActionType: 3,
      Enabled: true,
      TriggerMatchingType: 0,
    };
    const privateHeader = {
      ActionParameter1: "Cache-Control",
      ActionParameter2: "private, no-store",
      ActionType: 5,
      Enabled: true,
      TriggerMatchingType: 0,
    };
    expect(bunny.calls()).toEqual([
      getZone,
      save({
        ...ttl,
        Description: bypass,
        Guid: "original",
        Triggers: privateRequests,
      }),
      save({ ...privateHeader, Triggers: privateRequests }),
      save({ ...ttl, Triggers: privateResponses }),
      save({ ...privateHeader, Triggers: privateResponses }),
      save({
        ActionParameter1: "Vary",
        ActionParameter2:
          "Accept-Encoding, Accept-Language, Cookie, Authorization, Proxy-Authorization, X-Theme",
        ActionType: 5,
        Triggers: [
          {
            Parameter1: "ETag",
            PatternMatches: ['*"p1.*'],
            PatternMatchingType: 0,
            Type: 2,
          },
        ],
      }),
      save({
        ActionParameter1: "Cache-Control",
        ActionParameter2: "private, max-age=31536000, immutable",
        ActionType: 5,
        Triggers: [
          {
            Parameter1: "X-Tickets-Origin-Cache",
            PatternMatches: ["private, max-age=31536000, immutable"],
            PatternMatchingType: 0,
            Type: 2,
          },
        ],
      }),
      [
        "POST",
        zonePath,
        {
          ...expectedZoneSettings,
          CacheKeyHeaders:
            "X-Theme,ACCEPT-LANGUAGE,Cookie,Authorization,Proxy-Authorization",
        },
      ],
    ]);
    for (const [, , body] of bunny.calls().slice(2, -1)) {
      expect(body).not.toHaveProperty("Guid");
    }
  });
});
