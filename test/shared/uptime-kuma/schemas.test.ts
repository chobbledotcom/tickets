import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type * as v from "valibot";
import { UptimeKumaError } from "#shared/uptime-kuma/error.ts";
import {
  AddResponseSchema,
  LoginResponseSchema,
  MonitorListSchema,
  parseKumaResponse,
} from "#shared/uptime-kuma/schemas.ts";
import { safeMonitorFields } from "#test/shared/uptime-kuma/support.ts";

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

const failureDetail = (
  label: string,
  schema: v.GenericSchema,
  value: unknown,
): string => {
  try {
    parseKumaResponse(label, schema, value);
    throw new Error("Expected schema rejection");
  } catch (error) {
    expect(error).toBeInstanceOf(UptimeKumaError);
    return (error as UptimeKumaError).detail ?? "";
  }
};

describe("Uptime Kuma schema diagnostic details", () => {
  it("names the numeric monitor id, field, rule, and value shape without secrets", () => {
    const detail = failureDetail("monitorList", MonitorListSchema, {
      "42": rawMonitor({ timeout: 48.8 }),
    });

    expect(detail).toBe("monitorList 42.timeout:safe_integer(non-integer)");
    expect(detail).not.toContain("secret");
  });

  it("masks non-numeric monitorList entry keys including dotted ones", () => {
    const detail = failureDetail("monitorList", MonitorListSchema, {
      "secret.key": rawMonitor({ timeout: 0 }),
    });

    expect(detail).toBe("monitorList <non-numeric>.timeout:min_value(integer)");
    expect(detail).not.toContain("secret");
    expect(detail).not.toContain("key");
  });

  it("uses <root> when the top-level monitorList value has the wrong type", () => {
    expect(failureDetail("monitorList", MonitorListSchema, null)).toBe(
      "monitorList <root>:record(null)",
    );
    expect(
      failureDetail("monitorList", MonitorListSchema, {
        "42": rawMonitor({ timeout: [] }),
      }),
    ).toBe("monitorList 42.timeout:number(array)");
  });

  it("flattens union errors and caps the issue count at five without leaking values", () => {
    const detail = failureDetail("login", LoginResponseSchema, {
      msg: "secret-reply",
      msgi18n: "secret-flag",
      ok: "secret-ok",
    });

    expect(detail.startsWith("login ")).toBe(true);
    expect(detail.split(", ")).toHaveLength(5);
    expect(detail).not.toContain("secret");
  });

  it("keeps fixed field names on non-monitorList responses", () => {
    const detail = failureDetail("add", AddResponseSchema, {
      monitorID: 0,
      ok: true,
    });

    expect(detail).toContain("monitorID:min_value(integer)");
  });
});
