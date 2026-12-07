import { World } from "@cucumber/cucumber";
import type { Page } from "playwright";
import type { AppBrowser, BrowserSession } from "#e2e/browser.ts";
import {
  type BookerIdentity,
  config,
  newBookerIdentity,
  type OwnerCredentials,
  randomId,
  randomOwnerCredentials,
} from "#e2e/config.ts";
import type { InstalledFault, SealedOrderSnapshot } from "#e2e/db-fault.ts";
import { type BookingIdentity, login, runSetup } from "#e2e/flow.ts";
import type { SealedQuestionSet } from "#e2e/listing-flow.ts";
import type {
  BuiltOrderCatalog,
  OrderCatalog,
  OrderJourneyIdentity,
} from "#e2e/order-flow.ts";
import type { RefusalProbeReport } from "#e2e/providers/sumup-callback.ts";
import type {
  PaidSandboxCheckout,
  PaymentProvider,
} from "#e2e/providers/types.ts";
import type { AppServer } from "#e2e/server.ts";
import { parseLiveTarget } from "#e2e/targets.ts";
import type { Tunnel } from "#e2e/tunnel.ts";
import { newJournal, type ScenarioJournal, writeJournal } from "./journal.ts";

/** Everything that makes this scenario's values selectable and unique. */
export interface ScenarioIdentity {
  booker: BookerIdentity;
  caseId: string;
  listingName: string;
  owner: OwnerCredentials;
  runId: string;
}

/** The infrastructure one running scenario owns. */
export interface ScenarioInfra {
  browser: AppBrowser;
  owner: BrowserSession;
  server: AppServer;
  tunnel: Tunnel;
  visitor: BrowserSession;
}

/** The typed per-scenario refund result the summary reports on. */
export interface RefundState {
  outcome: "refund_recorded" | "refund_observing";
  provider: string;
}

/** Mutable per-scenario state updated through one immutable spread helper. */
export interface WorldExtras {
  bookingPriceMinor?: number;
  hostedCheckoutUrl?: string;
  listingId?: number;
  listingPath?: string;
  questionSet?: SealedQuestionSet;
  recurringPriceMinor?: number;
  sealedSnapshot?: SealedOrderSnapshot;
}

const EXTRA_LABELS: Record<keyof WorldExtras, string> = {
  bookingPriceMinor: "the scenario booking price",
  hostedCheckoutUrl: "the recorded Stripe cancel URL",
  listingId: "the published listing's numeric id",
  listingPath: "the published listing's booking path",
  questionSet: "the scenario's custom questions",
  recurringPriceMinor: "the subscription recurring price",
  sealedSnapshot: "the pre-settlement sealed order snapshot",
};

const required = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) {
    throw new Error(
      `${what} is not set up yet in this scenario — a step ran out of order`,
    );
  }
  return value;
};

/** The pass-through step body: hand Cucumber's `this` world to `run`. Cucumber
 * calls a step function with the world as `this`, so an arrow loses it — this
 * one function carries that for every step that only delegates to the world. */
export const worldStep = (run: (world: LiveWorld) => Promise<void> | void) =>
  async function (this: LiveWorld): Promise<void> {
    await run(this);
  };

/** Register a table of `(stepText, value)` Cucumber steps that share one runner. */
export const registerWorldSteps = <Value>(
  defineStep: (
    text: string,
    body: (this: LiveWorld) => Promise<void>,
  ) => unknown,
  entries: readonly (readonly [string, Value])[],
  run: (world: LiveWorld, value: Value) => Promise<void> | void,
): void => {
  for (const [text, value] of entries) {
    defineStep(
      text,
      worldStep((world) => run(world, value)),
    );
  }
};

export class LiveWorld extends World {
  /** Set by the AfterStep hook so teardown knows the scenario's fate. */
  stepFailed = false;
  private checkout: PaidSandboxCheckout | null = null;
  fault: InstalledFault | null = null;
  private identity: ScenarioIdentity | null = null;
  infra: ScenarioInfra | null = null;
  private journal: ScenarioJournal | null = null;
  listingPath: string | null = null;
  registeredSite: { name: string; url: string } | null = null;
  private provider: PaymentProvider | null = null;
  refundState: RefundState | null = null;
  private secondOwner: BrowserSession | null = null;
  private secrets: Record<string, string> | null = null;
  private ownerPrepared = false;
  private builtOrder: BuiltOrderCatalog | null = null;
  heldReturnUrl: string | null = null;
  private pendingReturnTab: Page | null = null;
  private pendingReturnTarget: string | null = null;
  refusalProbeReport: RefusalProbeReport | null = null;
  private orderNames: OrderCatalog | null = null;
  private extras: WorldExtras = {};

  /** Record scenario facts in one immutable state update. */
  record(patch: WorldExtras): void {
    // single-assignment-ignore: Cucumber World holds per-scenario step state
    this.extras = { ...this.extras, ...patch };
  }

  /** Which provider this run targets ("free" for no provider). */
  readonly target = parseLiveTarget(process.env.E2E_PROVIDER);

  beginScenario(caseId: string): void {
    const runId = randomId(6);
    this.identity = {
      booker: newBookerIdentity(runId),
      caseId,
      listingName: `E2E Concert ${runId}`,
      owner: randomOwnerCredentials(),
      runId,
    };
    this.journal = newJournal(runId, caseId, this.target);
  }

  /* jscpd:ignore-start -- required world field getters share the same guard shape */
  get scenario(): ScenarioIdentity {
    return required(this.identity, "the scenario identity");
  }

  /** Note that the provider may have taken a refund after this step. */
  markRefundMayHaveLanded(): void {
    this.journal!.refundMayHaveLanded = true;
  }

  /** Everything the scenario acquired, failing loudly before it exists. */
  get resources(): ScenarioInfra {
    return required(this.infra, "the scenario's server, tunnel and browser");
  }

  /** The paid driver for this target — absent only for the free target. */
  get paidProvider(): {
    provider: PaymentProvider;
    secrets: Record<string, string>;
  } {
    const provider = required(this.provider, "the paid provider driver");
    const secrets = required(this.secrets, "the paid provider secrets");
    return { provider, secrets };
  }

  setPaidProvider(
    provider: PaymentProvider,
    secrets: Record<string, string>,
  ): void {
    this.provider = provider;
    this.secrets = secrets;
  }

  get paidCheckout(): PaidSandboxCheckout {
    return required(this.checkout, "the completed paid checkout identity");
  }
  /* jscpd:ignore-end */

  rememberCheckout(checkout: PaidSandboxCheckout): void {
    this.checkout = checkout;
    this.journal!.checkoutMayHaveHappened = true;
    this.journal!.resourceIds = {
      ...Object.fromEntries(
        Object.entries(checkout).filter(([key]) => key !== "provider"),
      ),
      ...this.journal!.resourceIds,
    };
  }

  /** Read a required field from `extras`, failing loudly if unset. */
  extra<K extends keyof WorldExtras>(key: K): NonNullable<WorldExtras[K]> {
    return required(this.extras[key], EXTRA_LABELS[key]) as NonNullable<
      WorldExtras[K]
    >;
  }

  get bookingPath(): string {
    return required(
      this.extras.listingPath ?? this.listingPath,
      EXTRA_LABELS.listingPath,
    );
  }

  /** The Stripe subscription id created by this scenario, if any. */
  get createdSubscriptionId(): string | undefined {
    return this.checkout?.provider === "stripe"
      ? this.checkout.subscriptionId
      : undefined;
  }

  /* jscpd:ignore-start -- required world field getters share the same guard shape */
  /** The required Stripe subscription id for subscription assertions. */
  get stripeSubscriptionId(): string {
    return required(
      this.createdSubscriptionId,
      "the Stripe subscription id from checkout",
    );
  }
  /* jscpd:ignore-end */

  /** The pooled site this scenario's owner registered, for every admin-side
   * built-sites assertion. */
  get pooledSite(): { name: string; url: string } {
    return required(this.registeredSite, "the registered pooled built site");
  }

  /** The booking this scenario is about, for every admin-side assertion. */
  get bookingIdentity(): BookingIdentity {
    return {
      booker: this.scenario.booker,
      listingName: this.scenario.listingName,
      priceMinor: this.extras.bookingPriceMinor ?? config.unitPrice,
    };
  }

  /** The second independently signed-in owner window (the stale-form race). */
  async secondOwnerWindow(): Promise<BrowserSession> {
    if (this.secondOwner === null) {
      const session = await this.resources.browser.session(
        `${this.scenario.caseId}-owner2`,
      );
      this.secondOwner = session;
    }
    return this.secondOwner;
  }

  installFault(fault: InstalledFault): void {
    this.fault = fault;
    this.journal!.refundMayHaveLanded = true;
  }

  recordRefundState(state: RefundState): void {
    this.refundState = state;
    this.journal!.finalLocalState = state.outcome;
    this.journal!.pendingObserved = state.outcome === "refund_observing";
  }

  /** First-run setup + admin login, run once per scenario by whichever Given
   * step needs the owner first. */
  async prepareOwner(): Promise<void> {
    if (this.ownerPrepared) return;
    this.ownerPrepared = true;
    const provider = this.target === "free" ? null : this.paidProvider.provider;
    const country =
      process.env.SETUP_COUNTRY?.trim() ||
      provider?.setupCountry ||
      config.setupCountry;
    const owner = this.resources.owner;
    await runSetup(owner, country, this.scenario.owner);
    await login(owner, this.scenario.owner);
  }

  rememberBuiltOrder(built: BuiltOrderCatalog, names: OrderCatalog): void {
    this.builtOrder = built;
    this.orderNames = names;
  }

  /* jscpd:ignore-start -- required world field getters share the same guard shape */
  get builtOrderCatalog(): BuiltOrderCatalog {
    return required(
      this.builtOrder,
      "the complex-order catalog (the owner has not published it yet)",
    );
  }

  get orderCatalogNames(): OrderCatalog {
    return required(
      this.orderNames,
      "the complex-order catalog names (the owner has not published it yet)",
    );
  }

  /** The order journey's identity: this scenario's booker and catalog names. */
  get orderIdentity(): OrderJourneyIdentity {
    return {
      booker: this.scenario.booker,
      catalog: this.orderCatalogNames,
      owner: this.scenario.owner,
    };
  }

  /** The exact intercepted return URL, before the replay step uses it. */
  get heldReturn(): string {
    return required(
      this.heldReturnUrl,
      "the held browser return URL (no return was intercepted yet)",
    );
  }

  /** The second tab the visitor opened on the pending payment return, and
   * the exact return URL it sits on — kept open together, because the
   * waiting steps read and drive the same live tab. */
  rememberPendingReturn(page: Page, url: string): void {
    this.pendingReturnTab = page;
    this.pendingReturnTarget = url;
  }

  /** The visitor's open tab on the pending payment return. */
  get pendingReturnPage(): Page {
    return required(
      this.pendingReturnTab,
      "the pending return tab (the visitor never opened it)",
    );
  }

  /** The exact return URL the pending tab first opened. */
  get pendingReturnUrl(): string {
    return required(
      this.pendingReturnTarget,
      "the pending return URL (the visitor never opened it)",
    );
  }

  get refusalProbes(): RefusalProbeReport {
    return required(
      this.refusalProbeReport,
      "the callback refusal probes (they have not been delivered yet)",
    );
  }
  /* jscpd:ignore-end */

  recordPhase(phase: string): void {
    this.journal?.phases.push({ at: new Date().toISOString(), phase });
  }

  recordObservation(observation: string): void {
    if (this.journal !== null) {
      this.journal.finalProviderObservation = observation;
    }
  }

  /** Persist the journal; called as the scenario progresses and at teardown. */
  async saveJournal(): Promise<void> {
    if (this.journal !== null) await writeJournal(this.journal);
  }
}
