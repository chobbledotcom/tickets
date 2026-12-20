import type { BuiltSite } from "#db/built-sites/types.ts";
import { t } from "#i18n";
import { bearerAuthorization } from "#shared/bearer.ts";
import { logDebug } from "#shared/logger.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { siteRefusal } from "#shared/site-hosting.ts";
import {
  type UptimeKumaClient,
  type UptimeKumaListItem,
  uptimeKumaClientApi,
} from "./client.ts";
import {
  getEnabledUptimeKumaConfigOrNull,
  type UptimeKumaConfig,
} from "./config.ts";
import { kumaErrorMessage } from "./errors.ts";
import {
  findRaceWinner,
  findSiteMonitor,
  firstById,
  lowestByIdOrNull,
  monitorDetails,
  sharedGroups,
  type UptimeKumaMonitorDetails,
} from "./matching.ts";
import {
  groupMonitorInput,
  scheduledUrl,
  siteMonitorInput,
  UPTIME_KUMA_GROUP_NAME,
} from "./monitor-input.ts";
import { reportKumaFailure } from "./report.ts";
import type { UptimeKumaGroup } from "./schemas.ts";

export type UptimeKumaMonitorState =
  | { kind: "unconfigured" }
  | { error: string; kind: "error" }
  | { kind: "missing" }
  | { kind: "found"; monitor: UptimeKumaMonitorDetails };

type AddedMonitor = { created: boolean; monitorId: number };

type AddResult = Result<AddedMonitor>;

const withClient = async <Value>(
  config: UptimeKumaConfig,
  use: (client: UptimeKumaClient) => Promise<Value>,
): Promise<Value> => {
  const client = await uptimeKumaClientApi.connect(config);
  logDebug("UptimeKuma", "connect ok");
  try {
    await client.login(config.username, config.password);
    logDebug("UptimeKuma", "login ok");
    return await use(client);
  } finally {
    client.disconnect();
  }
};

const withMonitors = <Value>(
  config: UptimeKumaConfig,
  use: (
    client: UptimeKumaClient,
    monitors: UptimeKumaListItem[],
    groups: UptimeKumaGroup[],
  ) => Promise<Value> | Value,
): Promise<Value> =>
  withClient(config, async (client) => {
    const monitors = await client.getMonitors();
    logDebug("UptimeKuma", `monitorList ok count=${monitors.length}`);
    return await use(client, monitors, sharedGroups(monitors));
  });

const withConfiguredKuma = async <Value>(
  operation: "add" | "load",
  unavailable: () => Value,
  failed: (error: unknown) => Value,
  use: (config: UptimeKumaConfig) => Promise<Value>,
): Promise<Value> => {
  const config = getEnabledUptimeKumaConfigOrNull();
  if (config === null) return unavailable();
  try {
    return await use(config);
  } catch (error) {
    reportKumaFailure(operation, error);
    return failed(error);
  }
};

const groupForAdd = async (
  client: UptimeKumaClient,
  groups: UptimeKumaGroup[],
): Promise<UptimeKumaGroup> => {
  const existing = lowestByIdOrNull(groups);
  if (existing !== null) return existing;
  await client.addMonitor(groupMonitorInput());
  return firstById(
    sharedGroups(await client.getMonitors()),
    t("built_sites.kuma_new_group_missing", {
      name: UPTIME_KUMA_GROUP_NAME,
    }),
  );
};

const finishMonitorAdd = async (
  client: UptimeKumaClient,
  monitors: UptimeKumaListItem[],
  url: string,
  authorization: string,
  monitorId: number,
): Promise<AddedMonitor> => {
  const found = findRaceWinner(monitors, url, authorization);
  if (found.kind === "missing") {
    throw new Error(t("built_sites.kuma_new_monitor_missing", { url }));
  }
  const winner = found.monitor;
  const created = winner.id === monitorId;
  if (created) return { created, monitorId };
  const createdMonitorExists = monitors.some(
    (monitor) => monitor.id === monitorId,
  );
  if (createdMonitorExists) await client.deleteMonitor(monitorId);
  return { created, monitorId: winner.id };
};

const addToGroup = async (
  client: UptimeKumaClient,
  site: BuiltSite,
  config: UptimeKumaConfig,
  scheduledTaskKey: string,
  group: UptimeKumaGroup,
  url: string,
  authorization: string,
): Promise<AddedMonitor> => {
  const currentMonitors = await client.getMonitors();
  const raceWinner = findRaceWinner(currentMonitors, url, authorization);
  if (raceWinner.kind === "found") {
    return { created: false, monitorId: raceWinner.monitor.id };
  }
  const monitorId = await client.addMonitor(
    siteMonitorInput(site, config, group.id, scheduledTaskKey),
  );
  return await finishMonitorAdd(
    client,
    await client.getMonitors(),
    url,
    authorization,
    monitorId,
  );
};

const addFromMonitors = async (
  client: UptimeKumaClient,
  monitors: UptimeKumaListItem[],
  groups: UptimeKumaGroup[],
  site: BuiltSite,
  config: UptimeKumaConfig,
  scheduledTaskKey: string,
): Promise<AddResult> => {
  const url = scheduledUrl(site);
  const authorization = bearerAuthorization(scheduledTaskKey);
  const existing = findSiteMonitor(monitors, url, authorization);
  if (existing.kind === "found") {
    return okResult({ created: false, monitorId: existing.monitor.id });
  }
  if (existing.kind === "ambiguous") {
    return siteRefusal(t("built_sites.kuma_duplicate_monitor", { url }));
  }
  const group = await groupForAdd(client, groups);
  return okResult(
    await addToGroup(
      client,
      site,
      config,
      scheduledTaskKey,
      group,
      url,
      authorization,
    ),
  );
};

const loadConfigured = (
  site: BuiltSite,
  config: UptimeKumaConfig,
): Promise<UptimeKumaMonitorState> => {
  const scheduledTaskKey = site.scheduledTaskKey;
  if (scheduledTaskKey === null) return Promise.resolve({ kind: "missing" });
  return withMonitors(config, (_client, monitors, _groups) => {
    const url = scheduledUrl(site);
    const found = findSiteMonitor(
      monitors,
      url,
      bearerAuthorization(scheduledTaskKey),
    );
    return found.kind === "found"
      ? { kind: "found", monitor: monitorDetails(found.monitor, url) }
      : found.kind === "ambiguous"
        ? {
            error: t("built_sites.kuma_duplicate_monitor", { url }),
            kind: "error",
          }
        : { kind: "missing" };
  });
};

const load = (site: BuiltSite): Promise<UptimeKumaMonitorState> =>
  withConfiguredKuma<UptimeKumaMonitorState>(
    "load",
    () => ({ kind: "unconfigured" }),
    (error) => ({ error: kumaErrorMessage(error), kind: "error" }),
    (config) => loadConfigured(site, config),
  );

const add = (site: BuiltSite): Promise<AddResult> =>
  withConfiguredKuma<AddResult>(
    "add",
    () => siteRefusal(t("built_sites.kuma_add_unconfigured"), 503),
    (error) => errorResult(kumaErrorMessage(error)),
    (config) => {
      const scheduledTaskKey = site.scheduledTaskKey;
      if (scheduledTaskKey === null) {
        return Promise.resolve(siteRefusal(t("built_sites.kuma_needs_key")));
      }
      return withMonitors(config, (client, monitors, groups) =>
        addFromMonitors(
          client,
          monitors,
          groups,
          site,
          config,
          scheduledTaskKey,
        ),
      );
    },
  );

export const uptimeKumaMonitorService = { add, load };
