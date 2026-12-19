import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import * as v from "valibot";
import {
  applyPullZoneCachePolicy,
  DRY_RUN_PULL_ZONE,
  ZoneCacheSchema,
} from "#shared/bunny-cache-policy.ts";
import { errorResult, okResult } from "#shared/result.ts";
import {
  expectedEdgeRules,
  expectedZoneSettings,
  installedZone,
} from "#test/scripts/cache-settings.ts";

const ok = okResult(undefined);

const scriptRule = {
  ActionType: 21,
  Description: "Linked script",
  Enabled: true,
  ExtraActions: null,
  Guid: "link",
  OrderIndex: 0,
  ReadOnly: true,
  TriggerMatchingType: 0,
  Triggers: null,
};
const [bypassRule] = expectedEdgeRules();
const bypass = bypassRule!.Description;
const existing = {
  ...scriptRule,
  ActionType: 3,
  Description: bypass,
  Guid: "original",
  OrderIndex: -30,
  ReadOnly: false,
};
const zoneWith = (...EdgeRules: object[]) => ({
  ...expectedZoneSettings,
  CacheControlPublicMaxAgeOverride: 600,
  CacheKeyHeaders: "X-Theme, ACCEPT-LANGUAGE, x-theme",
  EdgeRules,
  EnableSmartCache: false,
});

const policyTarget = (
  rawZone: unknown,
  fail?: { read?: string; rule?: string; update?: string },
) => {
  const parsed = v.safeParse(ZoneCacheSchema, rawZone);
  const readZone = spy(() =>
    Promise.resolve(
      fail?.read
        ? errorResult(fail.read)
        : parsed.success
          ? okResult(parsed.output)
          : errorResult("invalid zone"),
    ),
  );
  const saveRule = spy((_rule: unknown) =>
    Promise.resolve(
      fail?.rule ? errorResult(fail.rule) : { ok: true as const },
    ),
  );
  const updateZone = spy((_settings: unknown) =>
    Promise.resolve(
      fail?.update ? errorResult(fail.update) : { ok: true as const },
    ),
  );
  return {
    rules: () => saveRule.calls.map(({ args: [rule] }) => rule),
    target: { readZone, saveRule, updateZone, zoneId: 66 },
    updates: () => updateZone.calls.map(({ args: [settings] }) => settings),
  };
};

describe("Bunny pull-zone cache policy", () => {
  it("parses DRY_RUN_PULL_ZONE against ZoneCacheSchema", () => {
    expect(DRY_RUN_PULL_ZONE).toEqual({
      ...expectedZoneSettings,
      CacheControlMaxAgeOverride: 0,
      CacheKeyHeaders: null,
      DisableCookies: true,
      EdgeRules: [],
      EnableSmartCache: true,
    });
    expect(v.safeParse(ZoneCacheSchema, DRY_RUN_PULL_ZONE)).toEqual({
      issues: undefined,
      output: DRY_RUN_PULL_ZONE,
      success: true,
      typed: true,
    });
  });

  for (const [reason, raw] of [
    [
      "an absent cache lifetime",
      { ...zoneWith(), CacheControlMaxAgeOverride: undefined },
    ],
    [
      "an absent Smart Cache setting",
      { ...zoneWith(), EnableSmartCache: undefined },
    ],
    [
      "an unknown cache lifetime",
      { ...zoneWith(), CacheControlMaxAgeOverride: -2 },
    ],
    [
      "a fractional browser cache override",
      { ...zoneWith(), CacheControlPublicMaxAgeOverride: 1.5 },
    ],
    [
      "a negative edge script execution phase",
      { ...zoneWith(), EdgeScriptExecutionPhase: -1 },
    ],
  ] as const) {
    it(`rejects ${reason} in ZoneCacheSchema`, () => {
      expect(v.safeParse(ZoneCacheSchema, raw).success).toBe(false);
    });
  }

  it("reads without writing in check mode", async () => {
    const mock = policyTarget(zoneWith(scriptRule, existing));
    expect(await applyPullZoneCachePolicy(mock.target, "check")).toEqual(ok);
    expect(mock.rules()).toEqual([]);
    expect(mock.updates()).toEqual([]);
  });

  it("installs privacy guards without activating HTML caching in guard mode", async () => {
    const mock = policyTarget({
      ...expectedZoneSettings,
      AddHostHeader: false,
      CacheControlMaxAgeOverride: 0,
      CacheKeyHeaders: null,
      DisableCookies: true,
      EdgeRules: [scriptRule],
      EnableHostnameVary: false,
      EnableSmartCache: true,
      IgnoreQueryStrings: true,
    });
    expect(await applyPullZoneCachePolicy(mock.target, "guard")).toEqual(ok);
    expect(mock.rules()).toEqual(expectedEdgeRules());
    expect(mock.updates()).toEqual([
      {
        AddHostHeader: true,
        CacheKeyHeaders: expectedZoneSettings.CacheKeyHeaders,
        DisableCookies: false,
        EnableHostnameVary: true,
        IgnoreQueryStrings: false,
      },
    ]);
  });

  it("makes no writes in guard mode when privacy rules and safety settings already match", async () => {
    const mock = policyTarget({
      ...installedZone,
      CacheControlMaxAgeOverride: 0,
      EnableSmartCache: true,
    });
    expect(await applyPullZoneCachePolicy(mock.target, "guard")).toEqual(ok);
    expect(mock.rules()).toEqual([]);
    expect(mock.updates()).toEqual([]);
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
      for (const mode of ["check", "guard", "apply"] as const) {
        const mock = policyTarget(zoneWith(existing, rule));
        expect(await applyPullZoneCachePolicy(mock.target, mode)).toEqual({
          canDeploy: false,
          error: expect.stringContaining(`active rule "${label}"`),
          ok: false,
          stage: "conflict",
        });
        expect(mock.rules()).toEqual([]);
        expect(mock.updates()).toEqual([]);
      }
    });
  }

  for (const [reason, rules] of [
    [
      "a duplicate managed rule",
      [existing, { ...existing, Guid: "duplicate" }],
    ],
    ["a read-only managed rule", [{ ...existing, ReadOnly: true }]],
    ["a managed rule with null Guid", [{ ...existing, Guid: null }]],
    ["a managed rule with empty Guid", [{ ...existing, Guid: "" }]],
  ] as const) {
    it(`refuses ${reason} before any write`, async () => {
      const mock = policyTarget(zoneWith(...rules));
      expect(await applyPullZoneCachePolicy(mock.target, "apply")).toEqual({
        canDeploy: false,
        error: expect.stringContaining(bypass),
        ok: false,
        stage: "conflict",
      });
      expect(mock.rules()).toEqual([]);
      expect(mock.updates()).toEqual([]);
    });
  }

  for (const [reason, zone, error, stage] of [
    [
      "a forced HTML lifetime when Smart Cache is off",
      { ...zoneWith(), CacheControlMaxAgeOverride: 1 },
      "Pull zone 66 forces an HTML cache lifetime of 1 seconds.",
      "lifetime",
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
      "conflict",
    ],
    [
      "an invalid existing cache key header",
      { ...zoneWith(existing), CacheKeyHeaders: "Accept-Language,X Theme" },
      "Pull zone 66 has an invalid cache key header.",
      "headers",
    ],
    [
      "a wildcard existing cache key header",
      { ...zoneWith(existing), CacheKeyHeaders: "Accept-Language,*" },
      "Pull zone 66 has an invalid cache key header.",
      "headers",
    ],
  ] as const) {
    it(`refuses ${reason} before any write`, async () => {
      const mock = policyTarget(zone);
      expect(await applyPullZoneCachePolicy(mock.target, "apply")).toEqual({
        canDeploy: false,
        error: expect.stringContaining(error),
        ok: false,
        stage,
      });
      expect(mock.rules()).toEqual([]);
      expect(mock.updates()).toEqual([]);
    });
  }

  it("ignores provider metadata, trigger order, and equivalent header lists", async () => {
    const mock = policyTarget({
      ...installedZone,
      CacheKeyHeaders:
        "  COOKIE,Proxy-Authorization,Authorization,accept-language,Cookie",
      EdgeRules: [
        ...installedZone.EdgeRules.map((rule) => ({
          ...rule,
          ActionParameter2:
            rule.ActionParameter1 === "Vary"
              ? "cookie, Accept-Encoding,Proxy-Authorization,Authorization,Accept-Language"
              : (rule.ActionParameter2 ?? ""),
          ActionParameter3: "",
          ExtraActions: rule.ExtraActions.length ? rule.ExtraActions : null,
          Triggers: rule.Triggers.toReversed().map((trigger) => ({
            ...trigger,
            Parameter1: trigger.Parameter1 ?? "",
          })),
        })),
        {
          ...scriptRule,
          ActionType: 0,
          Description: "Disabled zero-enum rule",
          Enabled: false,
          OrderIndex: 1,
          ReadOnly: false,
          Triggers: [
            { PatternMatches: ["*"], PatternMatchingType: 0, Type: 0 },
          ],
        },
      ],
      QueryStringVaryParameters: null,
    });
    expect(await applyPullZoneCachePolicy(mock.target, "apply")).toEqual(ok);
    expect(mock.rules()).toEqual([]);
    expect(mock.updates()).toEqual([]);
  });

  it("clears only the query allowlist and stale response override", async () => {
    const mock = policyTarget({
      ...installedZone,
      QueryStringVaryParameters: ["date"],
      UseStaleWhileOffline: true,
    });
    expect(await applyPullZoneCachePolicy(mock.target, "apply")).toEqual(ok);
    expect(mock.rules()).toEqual([]);
    expect(mock.updates()).toEqual([
      { QueryStringVaryParameters: [], UseStaleWhileOffline: false },
    ]);
  });

  const expectedRules = expectedEdgeRules();
  for (const [index, change] of [
    [0, { ActionParameter1: "60" }],
    [0, { ActionType: 5 }],
    [0, { Enabled: false }],
    [0, { ExtraActions: [] }],
    [0, { OrderIndex: 1 }],
    [0, { TriggerMatchingType: 1 }],
    [0, { Triggers: bypassRule!.Triggers.slice(1) }],
    [1, { ActionParameter1: null }],
    [1, { ActionParameter2: "public, max-age=60" }],
    [1, { ActionParameter3: "stray" }],
    [4, { ActionParameter2: "Accept-Encoding, Cookie" }],
  ] as const) {
    it(`repairs only rule ${index} for ${JSON.stringify(change)}`, async () => {
      const drifted = installedZone.EdgeRules.map((rule, current) =>
        current === index ? { ...rule, ...change } : rule,
      );
      const mock = policyTarget({ ...installedZone, EdgeRules: drifted });
      expect(await applyPullZoneCachePolicy(mock.target, "apply")).toEqual(ok);
      expect(mock.rules()).toEqual([
        { ...expectedRules[index], Guid: `rule-${index}` },
      ]);
      expect(mock.updates()).toEqual([]);
    });
  }

  it("repairs an existing rule and creates missing guards before updating settings", async () => {
    const disabled = {
      ...scriptRule,
      ActionType: 10,
      Enabled: false,
      OrderIndex: 1,
      ReadOnly: false,
    };
    const mock = policyTarget(zoneWith(scriptRule, disabled, existing));
    expect(await applyPullZoneCachePolicy(mock.target, "apply")).toEqual(ok);

    const [firstExpected, ...missingExpected] = expectedEdgeRules(
      "Accept-Encoding, Accept-Language, Cookie, Authorization, Proxy-Authorization, X-Theme",
    );
    expect(mock.rules()).toEqual([
      { ...firstExpected, Guid: "original" },
      ...missingExpected,
    ]);
    expect(mock.updates()).toEqual([
      {
        CacheControlPublicMaxAgeOverride: -1,
        CacheKeyHeaders:
          "X-Theme,ACCEPT-LANGUAGE,Cookie,Authorization,Proxy-Authorization",
      },
    ]);
  });

  it("stops immediately when reading, saving a rule, or updating zone settings fails", async () => {
    const readFailed = policyTarget(zoneWith(), { read: "read failed" });
    expect(await applyPullZoneCachePolicy(readFailed.target, "apply")).toEqual({
      canDeploy: false,
      error: "read failed",
      ok: false,
      stage: "read",
    });

    const ruleFailed = policyTarget(zoneWith(), { rule: "rule failed" });
    expect(await applyPullZoneCachePolicy(ruleFailed.target, "apply")).toEqual({
      canDeploy: false,
      error: "rule failed",
      ok: false,
      stage: "rule",
    });
    expect(ruleFailed.rules()).toHaveLength(1);
    expect(ruleFailed.updates()).toEqual([]);

    const updateFailed = policyTarget(zoneWith(), { update: "update failed" });
    expect(
      await applyPullZoneCachePolicy(updateFailed.target, "apply"),
    ).toEqual({
      canDeploy: false,
      error: "update failed",
      ok: false,
      stage: "settings",
    });
    expect(updateFailed.rules()).toHaveLength(6);
    expect(updateFailed.updates()).toHaveLength(1);
  });
});
