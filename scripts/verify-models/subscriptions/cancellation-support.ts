/** Shared provider observations and stored-ledger projections for cancellation. */
import { pick } from "@std/collections/pick";
import { eventGroup } from "#accounting/refs.ts";
import { sumOf } from "#fp";
import type { ProviderRead } from "#payment/provider-read.ts";
import type { RecordCell } from "#scripts/fp.ts";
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

const READ_BOUNDARIES: Record<
  "invoice" | "subscription",
  {
    identityKept: (current: CancellationProbe) => boolean;
    patch: (
      current: CancellationProbe,
      id: string,
      kept: boolean,
    ) => Partial<CancellationProbe>;
  }
> = {
  invoice: {
    identityKept: (current) => current.invoiceIdentityKept,
    patch: (current, id, kept) => ({
      invoiceIdentityKept: kept,
      invoiceReads: current.invoiceReads + 1,
      invoiceRequestId: id,
    }),
  },
  subscription: {
    identityKept: (current) => current.readIdentityKept,
    patch: (current, id, kept) => ({
      readIdentityKept: kept,
      readRequestId: id,
      reads: current.reads + 1,
    }),
  },
};

/** Keep the subscription and invoice targets independent, including on replay. */
export const observeCancellationRead = (
  probe: Pick<RecordCell<CancellationProbe>, "get" | "patch">,
  boundary: keyof typeof READ_BOUNDARIES,
  id: string,
  expectedId: string,
): void => {
  const entry = READ_BOUNDARIES[boundary];
  const current = probe.get();
  probe.patch(
    entry.patch(current, id, entry.identityKept(current) && id === expectedId),
  );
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

/** Forward a provider read to `"sub_wrong"` when a wrong-target fault is active. */
export const withWrongReadTarget =
  <Result>(
    wrongTarget: boolean,
    read: (id: string) => Result,
  ): ((id: string) => Result) =>
  (id) =>
    read(wrongTarget ? "sub_wrong" : id);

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
