/** Shared provider observations and stored-ledger projections for cancellation. */
import { pick } from "@std/collections/pick";
import { eventGroup } from "#accounting/refs.ts";
import { mapSequential, once, sumOf } from "#fp";
import type { ProviderRead } from "#payment/provider-read.ts";
import type { RecordCell } from "#scripts/fp.ts";
import type { CancellationFault } from "#scripts/verify-models/subscriptions/cancellation-facts.ts";
import { requireValue } from "#shared/required-value.ts";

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

/** Build a memoized fact producer that reruns only the scenario targeted by `fault`. */
export const faultedScenarioFacts = <
  Sample extends { readonly scenario: string },
  Fact extends { readonly scenario: string },
>(
  label: string,
  cases: readonly Sample[],
  faultScenarios: Partial<Record<CancellationFault, string>>,
  run: (sample: Sample, fault: CancellationFault) => Promise<Fact[]>,
): ((fault: CancellationFault) => Promise<Fact[]>) => {
  const cleanFacts = once(
    async (): Promise<Fact[]> =>
      (
        await mapSequential((sample: Sample) => run(sample, "none"))(cases)
      ).flat(),
  );
  return async (fault) => {
    const clean = structuredClone(await cleanFacts());
    const targetScenario = faultScenarios[fault];
    if (targetScenario === undefined) return clean;
    const sample = requireValue(
      cases.find((entry) => entry.scenario === targetScenario),
      `Missing ${label} case for fault: ${fault}`,
    );
    const firstIndex = clean.findIndex(
      (fact) => fact.scenario === targetScenario,
    );
    if (firstIndex === -1) {
      throw new Error(
        `Missing clean ${label} fact for scenario: ${targetScenario}`,
      );
    }
    const replacement = await run(sample, fault);
    const withoutTarget = clean.filter(
      (fact) => fact.scenario !== targetScenario,
    );
    return [
      ...withoutTarget.slice(0, firstIndex),
      ...replacement,
      ...withoutTarget.slice(firstIndex),
    ];
  };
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
