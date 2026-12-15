import {
  corruptOneFact,
  moveFields,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import { assessTax } from "#shared/tax/assessment.ts";
import {
  ADDED_CHARGE_GROSS,
  REVISED_CHARGE_GROSS,
  TAX_EVENTS,
  TAX_NODES,
  type TaxMachineEvent,
  type TaxMachineState,
  taxNodeOf,
} from "#shared/tax/machine-spec.ts";
import type { TaxAssessment } from "#shared/tax/types.ts";

const equal = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/** One independent oracle sum: lines and charges at their gross, modifiers at
 * their delta. */
const sumMinor = (
  lines: readonly { gross: number }[],
  charges: readonly { gross: number }[],
  modifiers: readonly { delta: number }[],
): number =>
  lines.reduce((sum, line) => sum + line.gross, 0) +
  charges.reduce((sum, charge) => sum + charge.gross, 0) +
  modifiers.reduce((sum, item) => sum + item.delta, 0);

/** Each allocated gross is a safe whole amount from zero up to the gross at
 * the same place in its basis. */
const withinBasis = (
  allocated: readonly { gross: number }[],
  basis: readonly { gross: number }[],
): boolean =>
  allocated.every(
    (item, index) =>
      Number.isSafeInteger(item.gross) &&
      item.gross >= 0 &&
      item.gross <= basis[index]!.gross,
  );

/** Independent arithmetic oracle only for these small integer representatives. */
export const validVatAssessment = (value: TaxAssessment): boolean => {
  const listed = sumMinor(
    value.basis.lines,
    value.basis.charges,
    value.basis.modifiers,
  );
  const policy = value.policy;
  const tax =
    policy.mode === "none"
      ? 0
      : Math.round(
          (listed * policy.rateBasisPoints) /
            (policy.mode === "add_to_total"
              ? 10000
              : 10000 + policy.rateBasisPoints),
        );
  const income = sumMinor(value.lines, value.charges, value.modifiers);
  return (
    value.taxableTotal === listed &&
    value.taxAmount === tax &&
    value.total === listed + (policy.mode === "add_to_total" ? tax : 0) &&
    income + tax === value.total &&
    value.lines.length === value.basis.lines.length &&
    value.charges.length === value.basis.charges.length &&
    value.modifiers.length === value.basis.modifiers.length &&
    withinBasis(value.charges, value.basis.charges) &&
    withinBasis(value.lines, value.basis.lines) &&
    value.lines.every(
      (line, index) => line.listingId === value.basis.lines[index]!.listingId,
    ) &&
    value.modifiers.every((item, index) => {
      const original = value.basis.modifiers[index]!;
      return (
        item.modifierId === original.modifierId &&
        Number.isSafeInteger(item.delta) &&
        (original.delta <= 0
          ? item.delta === original.delta
          : item.delta >= 0 && item.delta <= original.delta)
      );
    })
  );
};

/* jscpd:ignore-start -- static TLA record field type table, not code */
const fields = {
  ...moveFields,
  accepted: "Bool",
  arithmetic: "Bool",
  assessmentCorrect: "Bool",
  basisCorrect: "Bool",
  noProviderCall: "Bool",
  refusalCorrect: "Bool",
  revisionCorrect: "Bool",
  safe: "Bool",
  settingCorrect: "Bool",
  terminal: "Bool",
} as const;
export type VatAttempt = TlaFact<typeof fields> & {
  readonly sampleTag: string;
};
/* jscpd:ignore-end */

/** The charges an accepted event leaves: the charge event sets the first
 * one, the charge_add event adds one at the end, and other events keep them. */
const expectedCharges: Record<
  TaxMachineEvent["action"],
  (
    charges: TaxAssessment["basis"]["charges"],
  ) => TaxAssessment["basis"]["charges"]
> = {
  charge: ([, ...later]) => [{ gross: REVISED_CHARGE_GROSS }, ...later],
  charge_add: (charges) => [...charges, { gross: ADDED_CHARGE_GROSS }],
  refund: (charges) => charges,
  save: (charges) => charges,
  setting: (charges) => charges,
};

/** The basis an accepted event leaves. Only a charge event changes it. */
const expectedBasis = (
  basis: TaxAssessment["basis"],
  event: TaxMachineEvent,
): TaxAssessment["basis"] => ({
  ...basis,
  charges: expectedCharges[event.action](basis.charges),
});

/** The events that change the charges, which a refunded sale refuses. */
const CHARGE_ACTIONS: readonly TaxMachineEvent["action"][] = [
  "charge",
  "charge_add",
];
const changesCharges = (event: TaxMachineEvent): boolean =>
  CHARGE_ACTIONS.includes(event.action);

/** True when an accepted event must add a revision: a refund, or a save or a
 * charge change that alters an active sale. */
const addsRevision = (before: TaxMachineState, event: TaxMachineEvent) => {
  const held = before.booking.assessment;
  const changes: Record<TaxMachineEvent["action"], boolean> = {
    charge: held.basis.charges[0]!.gross !== REVISED_CHARGE_GROSS,
    charge_add: true,
    refund: true,
    save: !equal(held.policy, before.setting),
    setting: false,
  };
  return before.booking.kind === "active" && changes[event.action];
};

/** The assessment an accepted event leaves. A refunded sale keeps its own. */
const acceptedAssessment = (
  before: TaxMachineState,
  event: TaxMachineEvent,
): TaxAssessment => {
  const held = before.booking.assessment;
  if (before.booking.kind !== "active") return held;
  if (event.action === "save") return assessTax(held.basis, before.setting);
  if (changesCharges(event))
    return assessTax(expectedBasis(held.basis, event), held.policy);
  return held;
};

const laws = (
  before: TaxMachineState,
  after: TaxMachineState,
  event: TaxMachineEvent,
  accepted: boolean,
) => {
  const held = before.booking.assessment;
  const basis = accepted ? expectedBasis(held.basis, event) : held.basis;
  // A stale event refuses. A charge change on a refunded booking refuses too.
  const refuses =
    event.stale || (changesCharges(event) && before.booking.kind !== "active");
  return {
    arithmetic: validVatAssessment(after.booking.assessment),
    assessmentCorrect: equal(
      after.booking.assessment,
      accepted ? acceptedAssessment(before, event) : held,
    ),
    basisCorrect: equal(after.booking.assessment.basis, basis),
    noProviderCall: !event.movesMoney,
    refusalCorrect: accepted === !refuses && (accepted || equal(before, after)),
    revisionCorrect:
      after.booking.revision ===
      before.booking.revision + Number(accepted && addsRevision(before, event)),
    settingCorrect: equal(
      after.setting,
      event.action === "setting" ? event.policy : before.setting,
    ),
    terminal:
      after.booking.kind ===
      (accepted && event.action === "refund"
        ? "refunded"
        : before.booking.kind),
  };
};

const runVatEvent = (
  input: TaxMachineState,
  event: TaxMachineEvent,
): { readonly accepted: boolean; readonly after: TaxMachineState } => {
  try {
    return { accepted: true, after: event.run(input) };
  } catch {
    return { accepted: false, after: input };
  }
};

/** Retain every result, including unknown/unsafe targets and throwing mutations.
 * Never use the safety laws to decide which edges reach the checker. */
export const vatModel = () => {
  const initial = TAX_NODES.flatMap((node) =>
    node.reps.map((rep) => ({
      safe: validVatAssessment(rep.state.booking.assessment),
      sampleTag: rep.tag,
      state: node.id,
    })),
  );
  const attempts: VatAttempt[] = TAX_NODES.flatMap((node) =>
    node.reps.flatMap((rep) =>
      TAX_EVENTS.map((event) => {
        const before = structuredClone(rep.state);
        const { accepted, after } = runVatEvent(structuredClone(before), event);
        const checks = laws(before, after, event, accepted);
        return {
          ...checks,
          accepted,
          eventId: event.id,
          safe: Object.values(checks).every(Boolean),
          sampleTag: rep.tag,
          sourceState: taxNodeOf(before),
          targetState: taxNodeOf(after),
        };
      }),
    ),
  );
  return { attempts, initial };
};

/** Optional facts are a corruption-test seam; normal verification derives them live. */
export const vatModelData = async (model = vatModel()): Promise<string> =>
  tlaModule("VatLedgerData", [
    `VatStates == ${tlaSet(TAX_NODES.map((node) => node.id))}`,
    tlaRecords(
      "VatInitial",
      { safe: "Bool", state: "Str" },
      model.initial.map(({ state, safe }) => ({ safe, state })),
    ),
    tlaRecords(
      "VatAttempts",
      fields,
      model.attempts.map(({ sampleTag: _sampleTag, ...proof }) => proof),
    ),
  ]);

/** The model facts with every attempt that `isVictim` names corrupted. */
const corruptedVatData = async (
  isVictim: (attempt: VatAttempt) => boolean,
  missingMessage: string,
  corrupt: (attempt: VatAttempt) => VatAttempt,
): Promise<string> => {
  const model = vatModel();
  return vatModelData({
    ...model,
    attempts: [
      ...corruptOneFact(model.attempts, isVictim, missingMessage, corrupt),
    ],
  });
};

/** A settings change rewrites the recorded assessment of a past booking. */
export const corruptVatData = (): Promise<string> =>
  corruptedVatData(
    (attempt) => attempt.accepted && attempt.eventId === "setting_add",
    "No VAT setting change is available to corrupt.",
    (attempt) => ({ ...attempt, assessmentCorrect: false, safe: false }),
  );

/** A charge change goes through on a refunded sale. */
export const corruptVatChargeData = (): Promise<string> =>
  corruptedVatData(
    (attempt) =>
      !attempt.accepted &&
      attempt.eventId === "charge" &&
      attempt.sourceState === "refunded",
    "No refused charge change is available to corrupt.",
    (attempt) => ({
      ...attempt,
      accepted: true,
      refusalCorrect: false,
      safe: false,
    }),
  );
