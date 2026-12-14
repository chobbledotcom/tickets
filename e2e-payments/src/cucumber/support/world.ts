import { World } from "@cucumber/cucumber";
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
import type { Page } from "#scripts/playwright.ts";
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
  heldReturnUrl?: string;
  hostedCheckoutUrl?: string;
  listingId?: number;
  listingPath?: string;
  questionSet?: SealedQuestionSet;
  recurringPriceMinor?: number;
  refusalProbeReport?: RefusalProbeReport;
  registeredSite?: { name: string; url: string };
  sealedSnapshot?: SealedOrderSnapshot;
}

/* jscpd:ignore-start -- static data, not code */
const EXTRA_LABELS: Record<keyof WorldExtras, string> = {
  bookingPriceMinor: "the scenario booking price",
  heldReturnUrl: "the held browser return URL (no return was intercepted yet)",
  hostedCheckoutUrl: "the recorded Stripe cancel URL",
  listingId: "the published listing's numeric id",
  listingPath: "the published listing's booking path",
  questionSet: "the scenario's custom questions",
  recurringPriceMinor: "the subscription recurring price",
  refusalProbeReport:
    "the callback refusal probes (they have not been delivered yet)",
  registeredSite: "the registered pooled built site",
  sealedSnapshot: "the pre-settlement sealed order snapshot",
};
/* jscpd:ignore-end */

interface WorldState {
  builtOrder: BuiltOrderCatalog | null;
  checkout: PaidSandboxCheckout | null;
  extras: WorldExtras;
  fault: InstalledFault | null;
  identity: ScenarioIdentity | null;
  infra: ScenarioInfra | null;
  journal: ScenarioJournal | null;
  orderNames: OrderCatalog | null;
  ownerPrepared: boolean;
  pendingReturnTab: Page | null;
  pendingReturnTarget: string | null;
  provider: PaymentProvider | null;
  refundState: RefundState | null;
  secondOwner: BrowserSession | null;
  secrets: Record<string, string> | null;
  stepFailed: boolean;
}

const initialWorldState = (): WorldState => ({
  builtOrder: null,
  checkout: null,
  extras: {},
  fault: null,
  identity: null,
  infra: null,
  journal: null,
  orderNames: null,
  ownerPrepared: false,
  pendingReturnTab: null,
  pendingReturnTarget: null,
  provider: null,
  refundState: null,
  secondOwner: null,
  secrets: null,
  stepFailed: false,
});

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
  private currentState: WorldState = initialWorldState();

  /** Read-only snapshot of this scenario's state. */
  get state(): Readonly<WorldState> {
    return this.currentState;
  }

  /** Replace scenario state through one immutable update boundary. */
  private updateState(patch: Partial<WorldState>): void {
    // single-assignment-ignore: Cucumber World holds per-scenario step state
    this.currentState = { ...this.currentState, ...patch };
  }

  private updateJournal(
    update: (journal: ScenarioJournal) => ScenarioJournal,
  ): void {
    if (this.currentState.journal === null) return;
    this.updateState({ journal: update(this.currentState.journal) });
  }

  markStepFailed(): void {
    this.updateState({ stepFailed: true });
  }

  setInfra(infra: ScenarioInfra): void {
    this.updateState({ infra });
  }

  /** Record scenario facts in one immutable state update. */
  record(patch: WorldExtras): void {
    this.updateState({ extras: { ...this.currentState.extras, ...patch } });
  }

  /** Which provider this run targets ("free" for no provider). */
  readonly target = parseLiveTarget(process.env.E2E_PROVIDER);

  beginScenario(caseId: string): void {
    const runId = randomId(6);
    this.updateState({
      identity: {
        booker: newBookerIdentity(runId),
        caseId,
        listingName: `E2E Concert ${runId}`,
        owner: randomOwnerCredentials(),
        runId,
      },
      journal: newJournal(runId, caseId, this.target),
    });
  }

  /* jscpd:ignore-start -- required world field getters share the same guard shape */
  get scenario(): ScenarioIdentity {
    return required(this.state.identity, "the scenario identity");
  }

  /** Note that the provider may have taken a refund after this step. */
  markRefundMayHaveLanded(): void {
    this.updateJournal((journal) => ({
      ...journal,
      refundMayHaveLanded: true,
    }));
  }

  /** Everything the scenario acquired, failing loudly before it exists. */
  get resources(): ScenarioInfra {
    return required(
      this.state.infra,
      "the scenario's server, tunnel and browser",
    );
  }

  /** The paid driver for this target — absent only for the free target. */
  get paidProvider(): {
    provider: PaymentProvider;
    secrets: Record<string, string>;
  } {
    const provider = required(this.state.provider, "the paid provider driver");
    const secrets = required(this.state.secrets, "the paid provider secrets");
    return { provider, secrets };
  }

  setPaidProvider(
    provider: PaymentProvider,
    secrets: Record<string, string>,
  ): void {
    this.updateState({ provider, secrets });
  }

  get paidCheckout(): PaidSandboxCheckout {
    return required(
      this.state.checkout,
      "the completed paid checkout identity",
    );
  }
  /* jscpd:ignore-end */

  rememberCheckout(checkout: PaidSandboxCheckout): void {
    const checkoutResourceIds = Object.fromEntries(
      Object.entries(checkout).filter(([key]) => key !== "provider"),
    );
    this.updateState({ checkout });
    this.updateJournal((journal) => ({
      ...journal,
      checkoutMayHaveHappened: true,
      resourceIds: {
        ...checkoutResourceIds,
        ...journal.resourceIds,
      },
    }));
  }

  /** Read a required field from `extras`, failing loudly if unset. */
  extra<K extends keyof WorldExtras>(key: K): NonNullable<WorldExtras[K]> {
    return required(this.state.extras[key], EXTRA_LABELS[key]) as NonNullable<
      WorldExtras[K]
    >;
  }

  get bookingPath(): string {
    return this.extra("listingPath");
  }

  /** The Stripe subscription id created by this scenario, if any. */
  get createdSubscriptionId(): string | undefined {
    return this.state.checkout?.provider === "stripe"
      ? this.state.checkout.subscriptionId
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
    return this.extra("registeredSite");
  }

  /** The booking this scenario is about, for every admin-side assertion. */
  get bookingIdentity(): BookingIdentity {
    return {
      booker: this.scenario.booker,
      listingName: this.scenario.listingName,
      priceMinor: this.state.extras.bookingPriceMinor ?? config.unitPrice,
    };
  }

  /** The second independently signed-in owner window (the stale-form race). */
  async secondOwnerWindow(): Promise<BrowserSession> {
    if (this.state.secondOwner !== null) return this.state.secondOwner;
    const session = await this.resources.browser.session(
      `${this.scenario.caseId}-owner2`,
    );
    this.updateState({ secondOwner: session });
    return session;
  }

  installFault(fault: InstalledFault): void {
    this.updateState({ fault });
    this.updateJournal((journal) => ({
      ...journal,
      refundMayHaveLanded: true,
    }));
  }

  recordRefundState(refundState: RefundState): void {
    this.updateState({ refundState });
    this.updateJournal((journal) => ({
      ...journal,
      finalLocalState: refundState.outcome,
      pendingObserved: refundState.outcome === "refund_observing",
    }));
  }

  /** First-run setup + admin login, run once per scenario by whichever Given
   * step needs the owner first. */
  async prepareOwner(): Promise<void> {
    if (this.state.ownerPrepared) return;
    this.updateState({ ownerPrepared: true });
    const provider = this.target === "free" ? null : this.paidProvider.provider;
    const country =
      process.env.SETUP_COUNTRY?.trim() ||
      provider?.setupCountry ||
      config.setupCountry;
    const owner = this.resources.owner;
    await runSetup(owner, country, this.scenario.owner);
    await login(owner, this.scenario.owner);
  }

  rememberBuiltOrder(
    builtOrder: BuiltOrderCatalog,
    orderNames: OrderCatalog,
  ): void {
    this.updateState({ builtOrder, orderNames });
  }

  /* jscpd:ignore-start -- required world field getters share the same guard shape */
  get builtOrderCatalog(): BuiltOrderCatalog {
    return required(
      this.state.builtOrder,
      "the complex-order catalog (the owner has not published it yet)",
    );
  }

  get orderCatalogNames(): OrderCatalog {
    return required(
      this.state.orderNames,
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
    return this.extra("heldReturnUrl");
  }

  /** The second tab the visitor opened on the pending payment return, and
   * the exact return URL it sits on — kept open together, because the
   * waiting steps read and drive the same live tab. */
  rememberPendingReturn(
    pendingReturnTab: Page,
    pendingReturnTarget: string,
  ): void {
    this.updateState({ pendingReturnTab, pendingReturnTarget });
  }

  /** The visitor's open tab on the pending payment return. */
  get pendingReturnPage(): Page {
    return required(
      this.state.pendingReturnTab,
      "the pending return tab (the visitor never opened it)",
    );
  }

  /** The exact return URL the pending tab first opened. */
  get pendingReturnUrl(): string {
    return required(
      this.state.pendingReturnTarget,
      "the pending return URL (the visitor never opened it)",
    );
  }

  get refusalProbes(): RefusalProbeReport {
    return this.extra("refusalProbeReport");
  }
  /* jscpd:ignore-end */

  recordPhase(phase: string): void {
    this.updateJournal((journal) => ({
      ...journal,
      phases: [...journal.phases, { at: new Date().toISOString(), phase }],
    }));
  }

  recordObservation(finalProviderObservation: string): void {
    this.updateJournal((journal) => ({ ...journal, finalProviderObservation }));
  }

  /** Persist the journal; called as the scenario progresses and at teardown. */
  async saveJournal(): Promise<void> {
    if (this.state.journal !== null) await writeJournal(this.state.journal);
  }
}
