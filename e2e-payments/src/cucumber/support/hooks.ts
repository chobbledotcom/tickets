import { readFile } from "node:fs/promises";
import {
  After,
  AfterAll,
  AfterStep,
  Before,
  BeforeAll,
  type ITestCaseHookParameter,
  setDefaultTimeout,
  setWorldConstructor,
} from "@cucumber/cucumber";
import {
  type Examples,
  type GherkinDocument,
  type Pickle,
  TestStepResultStatus,
} from "@cucumber/messages";
import { launchAppBrowser } from "#e2e/browser.ts";
import {
  attemptEveryCleanup,
  cleanupErrorForScenario,
  type NamedCleanup,
} from "#e2e/cleanup.ts";
import { config, needsTunnel, providerSecrets } from "#e2e/config.ts";
import { log, warn } from "#e2e/log.ts";
import { providers } from "#e2e/providers/index.ts";
import { type AppServer, startAppServer } from "#e2e/server.ts";
import {
  CANNED_BUNNY_CASES,
  type LiveCaseId,
  parseLiveTarget,
} from "#e2e/targets.ts";
import {
  noTunnel,
  type SharedTunnel,
  startSharedTunnel,
  type Tunnel,
} from "#e2e/tunnel.ts";
import { LiveWorld, type ScenarioInfra } from "./world.ts";

setDefaultTimeout(config.stepTimeoutMs);

setWorldConstructor(LiveWorld);

/** One shared cloudflared tunnel for all paid scenarios in this job. */
// single-assignment-ignore: holds job-wide shared tunnel across hooks
let sharedTunnel: SharedTunnel | null = null;

BeforeAll({ timeout: config.startupTimeoutMs }, async () => {
  const target = parseLiveTarget(process.env.E2E_PROVIDER);
  if (needsTunnel(target)) {
    sharedTunnel = await startSharedTunnel();
  }
});

AfterAll({ timeout: config.teardownTimeoutMs }, async () => {
  const active = sharedTunnel;
  sharedTunnel = null;
  if (active) await active.stop();
});

/** Attach this scenario's server to the job-wide shared tunnel. */
const attachScenarioTunnel = async (serverPort: number): Promise<Tunnel> => {
  if (sharedTunnel === null) {
    throw new Error("shared tunnel was not started before the scenario ran");
  }
  const active = sharedTunnel;
  await active.attach(serverPort);
  return {
    isAlive: () => true,
    publicBaseUrl: active.publicBaseUrl(),
    stop: () => {
      active.detach();
      return Promise.resolve();
    },
  };
};

/** The `@case:<id>` tag of the scenario being run, when it carries one. */
const caseIdFromTag = (pickle: Pickle): string | null => {
  const tag = pickle.tags.find((t) => t.name.startsWith("@case:"));
  return tag ? tag.name.slice("@case:".length) : null;
};

/** The `case_id` cell of the Examples row a Scenario Outline pickle came
 * from, reached through the pickle's row AST node. */
const caseIdFromOutlineRow = (
  document: GherkinDocument,
  rowId: string,
): string | null => {
  const feature = document.feature;
  if (feature === undefined) return null;
  for (const child of feature.children) {
    const rule = child.rule;
    if (rule === undefined) continue;
    for (const ruleChild of rule.children) {
      const outline = ruleChild.scenario;
      if (outline === undefined || outline.examples.length === 0) continue;
      const found = caseIdInExamples(outline.examples, rowId);
      if (found !== null) return found;
    }
  }
  return null;
};

const caseIdInExamples = (
  examplesList: readonly Examples[],
  rowId: string,
): string | null => {
  for (const examples of examplesList) {
    const header = examples.tableHeader?.cells.map((c) => c.value) ?? [];
    const caseColumn = header.indexOf("case_id");
    for (const row of examples.tableBody) {
      if (row.id !== rowId) continue;
      const id = row.cells[caseColumn]?.value.trim();
      if (id !== undefined && id !== "") return id;
    }
  }
  return null;
};

/** The case id of the scenario being run: from its `@case:` tag, or from the
 * Examples `case_id` cell of the row a Scenario Outline pickle came from. */
const caseIdOf = (hook: ITestCaseHookParameter): string => {
  const fromTag = caseIdFromTag(hook.pickle);
  if (fromTag !== null) return fromTag;
  const rowId = hook.pickle.astNodeIds.at(-1);
  const fromRow =
    rowId !== undefined
      ? caseIdFromOutlineRow(hook.gherkinDocument, rowId)
      : null;
  if (fromRow !== null) return fromRow;
  throw new Error(
    `scenario "${hook.pickle.name}" carries no case id the harness can resolve`,
  );
};

/** Run `next` while keeping `cleanup` ready to unwind if `next` throws. */
const withUnwind = async <T>(
  cleanup: NamedCleanup,
  next: () => Promise<T>,
): Promise<T> => {
  try {
    return await next();
  } catch (error) {
    const unwound = await attemptEveryCleanup([cleanup]);
    for (const failure of unwound.errors) {
      warn(`startup unwind: ${failure.message}`);
    }
    throw error;
  }
};

const acquireSessions = async (
  world: LiveWorld,
  server: AppServer,
  tunnel: Tunnel,
): Promise<ScenarioInfra> => {
  const browser = await launchAppBrowser(tunnel.publicBaseUrl);
  return await withUnwind(
    { name: "browser", run: () => browser.stop() },
    async () => ({
      browser,
      owner: await browser.session(`${world.scenario.caseId}-owner`),
      server,
      tunnel,
      visitor: await browser.session(`${world.scenario.caseId}-visitor`),
    }),
  );
};

const acquireTunnelAndBrowser = async (
  world: LiveWorld,
  server: AppServer,
): Promise<ScenarioInfra> => {
  const tunnel = needsTunnel(world.target)
    ? await attachScenarioTunnel(server.port)
    : noTunnel(server.localBaseUrl);
  return await withUnwind({ name: "tunnel", run: () => tunnel.stop() }, () =>
    acquireSessions(world, server, tunnel),
  );
};

/** Acquire the scenario's server, tunnel, browser and sessions, releasing
 * everything already acquired (newest first) when a later acquisition fails —
 * a half-started scenario must not leak its app server or Chromium into the
 * scenarios after it. */
const acquireInfra = async (
  world: LiveWorld,
  cannedBunnyCalls: boolean,
): Promise<void> => {
  const server = await startAppServer(
    cannedBunnyCalls ? { SITE_BUILD_DRY_RUN: "true" } : {},
  );
  const infra = await withUnwind(
    { name: "app server", run: () => server.stop() },
    () => acquireTunnelAndBrowser(world, server),
  );
  world.setInfra(infra);
};

Before(
  { timeout: config.startupTimeoutMs },
  async function (this: LiveWorld, hook: ITestCaseHookParameter) {
    this.beginScenario(caseIdOf(hook));
    log(`— scenario ${this.scenario.caseId} (run ${this.scenario.runId})`);
    this.recordPhase("starting-infrastructure");

    // A canned-Bunny case gets an app server that answers the journey's Bunny
    // API calls from canned bodies (see CANNED_BUNNY_CASES).
    await acquireInfra(
      this,
      CANNED_BUNNY_CASES.includes(this.scenario.caseId as LiveCaseId),
    );

    if (this.target !== "free") {
      const driver = providers[this.target];
      this.setPaidProvider(driver, providerSecrets(this.target));
    }
    this.recordPhase("infrastructure-ready");
    await this.saveJournal();
  },
);

AfterStep(function (this: LiveWorld, { result }): void {
  if (
    result.status !== TestStepResultStatus.PASSED &&
    result.status !== TestStepResultStatus.SKIPPED
  ) {
    this.markStepFailed();
  }
});

After(
  { timeout: config.teardownTimeoutMs },
  async function (this: LiveWorld, hook: ITestCaseHookParameter) {
    const caseId = caseIdOf(hook);
    const infra = this.state.infra;
    if (infra === null) {
      // Startup itself failed: nothing to sweep but the journal.
      await this.saveJournal().catch(() => {
        // The journal write is best effort; startup already failed.
      });
      return;
    }

    // Diagnostics first, while the browser is still alive: a case-id-scoped
    // screenshot and HTML per session, the final journal, and — only when a step
    // failed — a bounded screenshot plus server-log tail attached to the report.
    const capture = attemptEveryCleanup([
      {
        name: "failure screenshots",
        run: async () => {
          if (!this.state.stepFailed) return;
          await infra.owner.dumpPage("scenario-failed").catch(() => {
            // The owner's dump failing must not stop the visitor's.
          });
          await infra.visitor.dumpPage("scenario-failed").catch(() => {
            // The step already failed; a missed screenshot has evidence
            // elsewhere.
          });
        },
      },
      {
        name: "attached diagnostics",
        run: async () => {
          if (!this.state.stepFailed) return;
          const png = await infra.owner.page.screenshot().catch(() => null);
          if (png) {
            await this.attach(png, {
              fileName: `${caseId}-failure.png`,
              mediaType: "image/png",
            });
          }
          const logTail = (
            await readFile(infra.server.logPath, "utf8").catch(() => "")
          )
            .split("\n")
            .slice(-40)
            .join("\n");
          await this.attach(logTail, {
            fileName: `${caseId}-server-tail.txt`,
            mediaType: "text/plain",
          });
        },
      },
      {
        name: "scenario journal",
        run: () => this.saveJournal(),
      },
    ]);
    const captured = await capture;

    const fault = this.state.fault;
    const paid = this.target === "free" ? null : this.paidProvider;
    const teardownSteps: NamedCleanup[] = [
      ...(fault ? [{ name: "database fault", run: () => fault.remove() }] : []),
      {
        name: "browser",
        // Closing the browser process closes every session's context with it;
        // browser.stop bounds the graceful close and hard-kills the process.
        run: () => infra.browser.stop(),
      },
      ...(paid
        ? [
            {
              name: `${this.target} provider resources`,
              run: () =>
                paid.provider.cleanup(
                  {
                    publicBaseUrl: infra.tunnel.publicBaseUrl,
                    ...(this.createdSubscriptionId === undefined
                      ? {}
                      : { subscriptionId: this.createdSubscriptionId }),
                  },
                  paid.secrets,
                ),
            },
          ]
        : []),
      { name: "tunnel", run: () => infra.tunnel.stop() },
      { name: "app server", run: () => infra.server.stop() },
    ];
    const teardown = await attemptEveryCleanup(teardownSteps);

    const outcome = { errors: [...captured.errors, ...teardown.errors] };
    for (const error of outcome.errors) {
      warn(`${caseId}: ${error.message}`);
    }
    const failure = cleanupErrorForScenario(outcome, this.state.stepFailed);
    if (failure) throw failure;
  },
);
