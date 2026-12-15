/** Shared provider observations and stored-ledger projections for cancellation. */
import { pick } from "@std/collections/pick";
import { eventGroup } from "#accounting/refs.ts";
import { lazyRef, sumOf } from "#fp";
import type { ProviderRead } from "#payment/provider-read.ts";
import type { CancellationFault } from "#scripts/verify-models/subscriptions/cancellation-facts.ts";
import { stripeApi } from "#shared/stripe.ts";

export type CancellationProbe = {
  cancels: number;
  requestId: string;
  reads: number;
  readRequestId: string;
  readIdentityKept: boolean;
  invoiceReads: number;
  invoiceRequestId: string;
  invoiceIdentityKept: boolean;
};

/** Immutable state cell updated across provider callbacks. */
export type StateCell<State extends object> = {
  get: () => State;
  update: (patch: Partial<State>) => State;
};

/** Build a state cell backed by `lazyRef` for callback-observed fixtures. */
export const createStateCell = <State extends object>(
  initial: State,
): StateCell<State> => {
  const [get, set] = lazyRef(() => initial);
  return {
    get,
    update: (patch) => {
      const next = { ...get(), ...patch };
      set(next);
      return next;
    },
  };
};

export type CancellationProvider<Sample, Probe> = <Result>(
  sample: Sample,
  fault: CancellationFault,
  run: (probe: Probe) => Promise<Result>,
) => Promise<Result>;

export const cancellationProbe = (): CancellationProbe => ({
  cancels: 0,
  invoiceIdentityKept: true,
  invoiceReads: 0,
  invoiceRequestId: "",
  readIdentityKept: true,
  readRequestId: "",
  reads: 0,
  requestId: "",
});

const readFields = {
  invoice: ["invoiceReads", "invoiceRequestId", "invoiceIdentityKept"],
  subscription: ["reads", "readRequestId", "readIdentityKept"],
} as const;

/** Keep the subscription and invoice targets independent, including on replay. */
export const observeCancellationRead = <Probe extends CancellationProbe>(
  probe: StateCell<Probe>,
  boundary: keyof typeof readFields,
  id: string,
  expectedId: string,
): void => {
  const [count, request, identity] = readFields[boundary];
  const current = probe.get();
  probe.update({
    [count]: current[count] + 1,
    [identity]: current[identity] && id === expectedId,
    [request]: id,
  } as Partial<Probe>);
};

/* jscpd:ignore-start -- a list of strings, not code */
const PROBE_FIELDS = [
  "cancels",
  "invoiceIdentityKept",
  "invoiceReads",
  "invoiceRequestId",
  "readIdentityKept",
  "readRequestId",
  "reads",
  "requestId",
] as const satisfies readonly (keyof CancellationProbe)[];
/* jscpd:ignore-end */

/** Keeps only the shared probe fields of an owner or checkout probe. */
export const cancellationProbeFacts = (
  probe: CancellationProbe,
): CancellationProbe => pick(probe, PROBE_FIELDS);

/** Capture before installing faults; restore every touched provider boundary. */
export const restoreCancellationProvider = (): (() => void) => {
  const previous = { ...stripeApi };
  return () => Object.assign(stripeApi, previous);
};

/** Runs one observation with its probe, then restores the provider boundaries. */
export const withRestoredProvider = async <Probe, Result>(
  restore: () => void,
  probe: Probe,
  run: (probe: Probe) => Promise<Result>,
): Promise<Result> => {
  try {
    return await run(probe);
  } finally {
    restore();
  }
};

const refusedReads = [
  {
    refusal: { reason: "rejected_request", status: "invalid" },
    suffix: "refused",
  },
  { refusal: { status: "missing" }, suffix: "missing" },
  {
    refusal: { reason: "timeout", status: "unavailable" },
    suffix: "unavailable",
  },
] as const satisfies readonly {
  refusal: ProviderRead<never>;
  suffix: string;
}[];

/** The same invalid, missing, and unavailable outcomes reach both entrypoints. */
export const cancellationRefusalCases = <Flags extends object>(
  prefix: string,
  flags: Flags,
) =>
  refusedReads.map(({ refusal, suffix }) => ({
    ...flags,
    refusal,
    scenario: `${prefix}-${suffix}`,
  }));

type CancellationLeg = {
  amount: number;
  kind: string;
  event_group?: string;
};

/** Count all selected group legs separately from the requested cash kind. */
export const cancellationLedgerSummary = (
  rows: readonly CancellationLeg[],
  kind: string,
  group?: string,
) => {
  const inGroup =
    group === undefined
      ? rows
      : rows.filter((row) => row.event_group === group);
  const matched = inGroup.filter((row) => row.kind === kind);
  return {
    cash: sumOf((row: CancellationLeg) => row.amount)(matched),
    legs: inGroup.length,
    matching: matched.length,
  };
};

export const cancellationInvoiceEvidence = async (
  rows: readonly CancellationLeg[],
  invoice: string,
) => {
  const group = await eventGroup(["renewal", invoice]);
  return {
    ...cancellationLedgerSummary(rows, "payment", group),
    group,
    invoice,
  };
};
