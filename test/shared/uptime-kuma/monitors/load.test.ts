import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { resetI18nForTest, t } from "#i18n";
import { MAINTENANCE_REQUEST_DEADLINE_MS } from "#shared/maintenance/definition.ts";
import { uptimeKumaClientApi } from "#shared/uptime-kuma/client.ts";
import {
  UptimeKumaError,
  type UptimeKumaErrorKind,
} from "#shared/uptime-kuma/error.ts";
import { UPTIME_KUMA_GROUP_NAME } from "#shared/uptime-kuma/monitor-input.ts";
import { uptimeKumaMonitorService } from "#shared/uptime-kuma/monitors.ts";
import { uptimeKumaConnectionError } from "#shared/uptime-kuma/socket.ts";
import {
  debugMessages,
  useDebugLogSpy,
  useErrorLogSpy,
} from "#test-utils/debug-log.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  configuredSite,
  connectFake,
  group,
  kumaEnv,
  runWithKeylessSite,
  siteMonitor,
} from "./support.test.ts";

describe("Uptime Kuma built-site monitor state", () => {
  const debugSpy = useDebugLogSpy();
  const errorSpy = useErrorLogSpy();
  it("uses the required shared group name", () => {
    expect(UPTIME_KUMA_GROUP_NAME).toBe("Chobble Tickets");
  });

  it("does not connect when Kuma is not configured", async () => {
    using _env = withEnv({
      CAN_BUILD_SITES: "true",
      UPTIME_KUMA_PASSWORD: undefined,
      UPTIME_KUMA_URL: undefined,
      UPTIME_KUMA_USERNAME: undefined,
    });
    let connections = 0;
    using _connect = stub(uptimeKumaClientApi, "connect", () => {
      connections += 1;
      return Promise.reject(new Error("must not connect"));
    });

    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      kind: "unconfigured",
    });
    expect(connections).toBe(0);
  });

  it("shows a missing monitor when the shared group does not exist", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      kind: "missing",
    });
  });

  it("shows a missing monitor without a retained key", async () => {
    const outcome = await runWithKeylessSite((site) =>
      uptimeKumaMonitorService.load(site),
    );

    expect(outcome.result).toEqual({ kind: "missing" });
    expect(outcome.connections).toBe(0);
  });

  it("shows a matching monitor from the shared group", async () => {
    using _env = withEnv(kumaEnv);
    using fake = connectFake([group(), siteMonitor()]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      kind: "found",
      monitor: {
        active: true,
        group: UPTIME_KUMA_GROUP_NAME,
        id: 22,
        intervalSeconds: 900,
        method: "POST",
        name: "Child site",
        url: "https://child.example.test/scheduled",
      },
    });
    expect(fake.disconnected()).toBe(true);
  });

  it("matches an equivalent scheduled URL with trailing slashes", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([
      group(),
      { ...siteMonitor(), url: "https://child.example.test/scheduled//" },
    ]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toMatchObject(
      { kind: "found", monitor: { id: 22 } },
    );
  });

  it("shows a paused matching monitor", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([
      group(),
      { ...siteMonitor(), active: false, interval: 3_600 },
    ]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toMatchObject(
      {
        kind: "found",
        monitor: { active: false, id: 22, intervalSeconds: 3_600 },
      },
    );
  });

  it("ignores unrelated groups and monitors with the shared group name", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([
      group(),
      siteMonitor(),
      { ...group(31), name: "Another group" },
      {
        ...siteMonitor(31),
        id: 32,
        name: UPTIME_KUMA_GROUP_NAME,
      },
    ]);
    expect(await uptimeKumaMonitorService.load(configuredSite())).toMatchObject(
      {
        kind: "found",
        monitor: { id: 22 },
      },
    );
  });

  it("does not mistake a monitor outside the shared group for this one", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([group(), siteMonitor(99)]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      kind: "missing",
    });
  });

  it("does not treat a GET check as the scheduled maintenance monitor", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([group(), { ...siteMonitor(), method: "GET" }]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      kind: "missing",
    });
  });

  it("matches a lowercase POST method", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([group(), { ...siteMonitor(), method: "post" }]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toMatchObject(
      { kind: "found", monitor: { id: 22 } },
    );
  });

  for (const scenario of [
    {
      change: { upsideDown: true },
      name: "an upside-down check",
    },
    {
      change: { conditions: [{ operator: "contains" }] },
      name: "a conditional check",
    },
    {
      change: { timeout: 0 },
      name: "a check whose timeout is zero",
    },
    {
      change: {
        timeout: MAINTENANCE_REQUEST_DEADLINE_MS / 1_000 - 0.01,
      },
      name: "a check with a fractional timeout just below the deadline",
    },
    {
      change: {
        timeout: Math.ceil(MAINTENANCE_REQUEST_DEADLINE_MS / 1_000) - 1,
      },
      name: "a check that times out before maintenance can finish",
    },
  ]) {
    it(`does not reuse ${scenario.name}`, async () => {
      using _env = withEnv(kumaEnv);
      using _fake = connectFake([
        group(),
        { ...siteMonitor(), ...scenario.change },
      ]);

      expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
        kind: "missing",
      });
    });
  }

  it("reuses a check whose timeout equals the maintenance deadline", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([
      group(),
      {
        ...siteMonitor(),
        timeout: Math.ceil(MAINTENANCE_REQUEST_DEADLINE_MS / 1_000),
      },
    ]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toMatchObject(
      { kind: "found", monitor: { id: 22 } },
    );
  });

  it("does not reuse a monitor that rejects the scheduled 204 response", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([group(), siteMonitor(11, ["200"])]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      kind: "missing",
    });
  });

  it("matches a monitor that accepts exactly the scheduled 204 response", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([group(), siteMonitor(11, ["204"])]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toMatchObject(
      { kind: "found", monitor: { id: 22 } },
    );
  });

  for (const acceptedStatusCodes of [["200-399"], ["100-599"]]) {
    it(`matches a monitor whose ${acceptedStatusCodes[0]} range includes 204`, async () => {
      using _env = withEnv(kumaEnv);
      using _fake = connectFake([
        group(),
        siteMonitor(11, acceptedStatusCodes),
      ]);

      expect(
        await uptimeKumaMonitorService.load(configuredSite()),
      ).toMatchObject({ kind: "found", monitor: { id: 22 } });
    });
  }

  for (const acceptedStatusCodes of [["205-399"], ["100-203"]]) {
    it(`ignores a monitor whose ${acceptedStatusCodes[0]} range excludes 204`, async () => {
      using _env = withEnv(kumaEnv);
      using _fake = connectFake([
        group(),
        siteMonitor(11, acceptedStatusCodes),
      ]);

      expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
        kind: "missing",
      });
    });
  }

  for (const [label, authorization] of [
    ["no bearer authorization", null],
    ["the wrong bearer authorization", "Bearer wrong"],
  ] as const) {
    it(`does not treat a POST check with ${label} as the monitor`, async () => {
      using _env = withEnv(kumaEnv);
      using _fake = connectFake([group(), { ...siteMonitor(), authorization }]);

      expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
        kind: "missing",
      });
    });
  }

  it("shows connection failures without leaking credentials", async () => {
    using _env = withEnv(kumaEnv);
    using _connect = stub(uptimeKumaClientApi, "connect", () =>
      Promise.reject(new Error("connection refused")),
    );

    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      error: "connection refused",
      kind: "error",
    });
    expect(debugMessages(errorSpy())).toEqual([
      '[Error] E_UPTIME_KUMA detail="load: error"',
    ]);
  });

  it("uses catalog copy for a malformed connection failure", async () => {
    using _env = withEnv({
      ...kumaEnv,
      I18N_REPLACEMENTS: "failed|stopped",
    });
    resetI18nForTest();
    try {
      using _connect = stub(uptimeKumaClientApi, "connect", () =>
        Promise.reject(uptimeKumaConnectionError({ password: "hidden" })),
      );

      expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
        error: "Uptime Kuma connection stopped.",
        kind: "error",
      });
    } finally {
      resetI18nForTest();
    }
  });

  for (const scenario of [
    {
      kind: "connection_closed",
      messageKey: "built_sites.kuma_connection_closed",
      name: "uses catalog copy for a closed connection",
    },
    {
      kind: "connection_timeout",
      messageKey: "built_sites.kuma_connection_timeout",
      name: "uses catalog copy for a connection timeout",
    },
    {
      kind: "incorrect_credentials",
      messageKey: "built_sites.kuma_incorrect_credentials",
      name: "uses catalog copy for incorrect credentials",
    },
    {
      kind: "invalid_response",
      messageKey: "built_sites.kuma_invalid_response",
      name: "uses catalog copy for an invalid response",
    },
    {
      kind: "request_timeout",
      messageKey: "built_sites.kuma_request_timeout",
      name: "uses catalog copy for a request timeout",
    },
    {
      kind: "unsupported_version",
      messageKey: "built_sites.kuma_unsupported_version",
      name: "uses catalog copy for an unsupported version",
    },
    {
      kind: "two_factor",
      messageKey: "built_sites.kuma_two_factor",
      name: "uses catalog copy for two-factor login",
    },
    {
      kind: "version_timeout",
      messageKey: "built_sites.kuma_version_timeout",
      name: "uses catalog copy for a missing version",
    },
    {
      kind: "monitor_list_timeout",
      messageKey: "built_sites.kuma_monitor_list_timeout",
      name: "uses catalog copy for a missing monitor list",
    },
  ] satisfies Array<{
    kind: UptimeKumaErrorKind;
    messageKey: string;
    name: string;
  }>) {
    it(scenario.name, async () => {
      using _env = withEnv(kumaEnv);
      using fake = connectFake([]);
      fake.client.login = () =>
        Promise.reject(new UptimeKumaError(scenario.kind));

      expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
        error: t(scenario.messageKey),
        kind: "error",
      });
      expect(debugMessages(errorSpy())).toEqual([
        `[Error] E_UPTIME_KUMA detail="load: ${scenario.kind}"`,
      ]);
    });
  }

  it("finds a monitor across duplicate shared groups", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([group(11), group(12), siteMonitor(12)]);

    expect(await uptimeKumaMonitorService.load(configuredSite())).toMatchObject(
      { kind: "found", monitor: { id: 22 } },
    );
  });

  it("reports duplicate monitors as an ambiguous setup", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([
      group(),
      siteMonitor(),
      { ...siteMonitor(), id: 23 },
    ]);
    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      error: t("built_sites.kuma_duplicate_monitor", {
        url: "https://child.example.test/scheduled",
      }),
      kind: "error",
    });
  });

  it("disconnects when login fails", async () => {
    using _env = withEnv(kumaEnv);
    using fake = connectFake([]);
    fake.client.login = () => Promise.reject(new Error("login failed"));

    expect(await uptimeKumaMonitorService.load(configuredSite())).toEqual({
      error: "login failed",
      kind: "error",
    });
    expect(fake.disconnected()).toBe(true);
  });

  it("logs safe milestones and failure details", async () => {
    using _env = withEnv(kumaEnv);
    using fake = connectFake([]);
    using _getMonitors = stub(fake.client, "getMonitors", () =>
      Promise.reject(
        new UptimeKumaError(
          "invalid_response",
          "monitorList 42.timeout:safe_integer(non-integer)",
        ),
      ),
    );

    await uptimeKumaMonitorService.load(configuredSite());

    expect(debugMessages(debugSpy())).toEqual([
      "[UptimeKuma] connect ok",
      "[UptimeKuma] login ok",
    ]);
    expect(debugMessages(errorSpy())).toEqual([
      '[Error] E_UPTIME_KUMA detail="load: invalid_response (monitorList 42.timeout:safe_integer(non-integer))"',
    ]);
  });

  it("logs the monitor count after a successful fetch", async () => {
    using _env = withEnv(kumaEnv);
    using _fake = connectFake([group(), siteMonitor()]);

    await uptimeKumaMonitorService.load(configuredSite());

    expect(debugMessages(debugSpy())).toContain(
      "[UptimeKuma] monitorList ok count=2",
    );
  });
});
