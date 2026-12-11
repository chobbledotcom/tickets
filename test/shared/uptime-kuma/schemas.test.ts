import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { UptimeKumaError } from "#shared/uptime-kuma/error.ts";
import {
  AddResponseSchema,
  LoginResponseSchema,
  parseKumaResponse,
  parseMonitorList,
} from "#shared/uptime-kuma/schemas.ts";
import { safeMonitorFields } from "#test/shared/uptime-kuma/support.ts";

const sharedGroup = {
  id: 1,
  name: "Chobble Tickets",
  parent: null,
  timeout: 0,
  type: "group",
};

const rawMonitor = (overrides: Record<string, unknown>) => ({
  ...safeMonitorFields,
  accepted_statuscodes: ["200-299"],
  active: true,
  authMethod: "bearer",
  bearer_token: "super-secret-token",
  headers: '{"Authorization":"Bearer header-secret"}',
  id: 42,
  interval: 61,
  method: "POST",
  name: "Secret site",
  parent: 1,
  type: "http",
  url: "https://secret.example.test/scheduled",
  ...overrides,
});

const failureDetail = (run: () => unknown): string => {
  try {
    run();
    throw new Error("Expected schema rejection");
  } catch (error) {
    expect(error).toBeInstanceOf(UptimeKumaError);
    return (error as UptimeKumaError).detail ?? "";
  }
};

describe("Uptime Kuma schema parsing and diagnostic details", () => {
  it("ignores HTTP-only fields on groups and monitors outside the shared group", () => {
    const items = parseMonitorList({
      "1": sharedGroup,
      "2": { id: 2, name: null, parent: 1, timeout: 0, type: "ping" },
      "3": { id: 3, name: "Outside", parent: 158, timeout: -1, type: "http" },
      "4": {
        id: 4,
        name: "Chobble Tickets",
        parent: null,
        timeout: 0,
        type: "ping",
      },
      "42": rawMonitor({ timeout: 48.8 }),
      "43": rawMonitor({ id: 43, timeout: 0 }),
      "158": { id: 158, name: null, parent: null, timeout: 0, type: "group" },
      "159": {
        id: 159,
        name: "Another group",
        parent: null,
        timeout: 0,
        type: "group",
      },
    });

    expect(items.map((item) => ({ id: item.id, type: item.type }))).toEqual([
      { id: 1, type: "group" },
      { id: 42, type: "http" },
      { id: 43, type: "http" },
    ]);
  });

  it("names the numeric monitor id, field, rule, and value shape without secrets", () => {
    const detail = failureDetail(() =>
      parseMonitorList({
        "1": sharedGroup,
        "42": rawMonitor({ timeout: -1 }),
      }),
    );

    expect(detail).toBe("monitorList 42.timeout:min_value(integer)");
    expect(detail).not.toContain("secret");
  });

  it("masks non-numeric monitorList entry keys including dotted ones", () => {
    const detail = failureDetail(() =>
      parseMonitorList({
        "1": sharedGroup,
        "secret.key": rawMonitor({ interval: 1.5 }),
      }),
    );

    expect(detail).toBe(
      "monitorList <non-numeric>.interval:safe_integer(non-integer)",
    );
    expect(detail).not.toContain("secret");
    expect(detail).not.toContain("key");
  });

  it("uses <root> when the top-level monitorList value has the wrong type", () => {
    expect(failureDetail(() => parseMonitorList(null))).toBe(
      "monitorList <root>:record(null)",
    );
    expect(
      failureDetail(() =>
        parseMonitorList({
          "1": sharedGroup,
          "42": rawMonitor({ timeout: [] }),
        }),
      ),
    ).toBe("monitorList 42.timeout:number(array)");
  });

  it("flattens union errors and caps the issue count at five without leaking values", () => {
    const detail = failureDetail(() =>
      parseKumaResponse("login", LoginResponseSchema, {
        msg: "secret-reply",
        msgi18n: "secret-flag",
        ok: "secret-ok",
      }),
    );

    expect(detail.startsWith("login ")).toBe(true);
    expect(detail.split(", ")).toHaveLength(5);
    expect(detail).not.toContain("secret");
  });

  it("keeps fixed field names on non-monitorList responses", () => {
    const detail = failureDetail(() =>
      parseKumaResponse("add", AddResponseSchema, {
        monitorID: 0,
        ok: true,
      }),
    );

    expect(detail).toContain("monitorID:min_value(integer)");
  });
});
