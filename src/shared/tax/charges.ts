/**
 * A taxed charge: an extra amount that a booking's stored tax counts. Its
 * ledger leg is an ordinary attendee charge, and its reference names the
 * booking order and the charge's position in that order's stored tax. That
 * reference is the only mark, so an untaxed charge can never pass for one.
 */

import { attendeeAccount, WRITEOFF } from "#accounting/accounts.ts";
import { MANUAL_ATTENDEE_CHARGE } from "#accounting/manual-entries.ts";
import { legReference, type RefPart } from "#accounting/refs.ts";
import { insertStatement } from "#accounting/rows.ts";
import {
  knownPart,
  type PagePart,
  projectPart,
  readPart,
} from "#db/fill-together.ts";
import type { SqlStatement } from "#db/sql.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { reassessmentStatements } from "#shared/tax/corrections.ts";
import {
  type StoredTaxAssessment,
  taxAssessmentGuard,
  taxAssessmentsPart,
  taxRevisionFence,
  taxRevisionGroup,
} from "#shared/tax/store.ts";
import { setTaxCharges, type TaxTransition } from "#shared/tax/transitions.ts";

/** The reference parts of the charge at `position` in a booking's tax. */
export const taxedChargeReferenceParts = (
  bookingGroup: string,
  position: number,
): RefPart[] => ["tax-charge", bookingGroup, position];

/** A Ledger entry that is a taxed charge, with the newest stored tax of its
 * booking order and the amount that tax counts for it. */
export type TaxedCharge = {
  gross: number;
  position: number;
  record: StoredTaxAssessment;
};

/** An untaxed charge has no match in the order's tax. */
const findTaxedChargeOrNull = async (
  transfer: Transfer,
  stored: readonly StoredTaxAssessment[],
): Promise<TaxedCharge | null> => {
  const opened = stored.find(
    (record) => record.eventGroup === transfer.eventGroup,
  );
  if (opened === undefined) return null;
  const record = requireValue(
    stored.findLast((row) => row.bookingGroup === opened.bookingGroup),
    "booking tax revision",
  );
  const { charges } = record.state.assessment.basis;
  const references = await Promise.all(
    charges.map((_charge, position) =>
      legReference(taxedChargeReferenceParts(record.bookingGroup, position)),
    ),
  );
  const position = references.indexOf(transfer.reference);
  return position < 0
    ? null
    : {
        gross: requireValue(
          charges[position],
          `Missing tax charge at ${position}`,
        ).gross,
        position,
        record,
      };
};

export const taxedChargePart = (
  transfer: Transfer,
): PagePart<TaxedCharge | null> => {
  if (transfer.kind !== MANUAL_ATTENDEE_CHARGE) return knownPart(null);
  return projectPart(
    taxAssessmentsPart([Number(transfer.source.id)]),
    (stored) => findTaxedChargeOrNull(transfer, stored),
  );
};

export const taxedChargeOrNull = (transfer: Transfer) =>
  readPart(taxedChargePart(transfer));

/** The guard that aborts a batch unless the order's newest revision is
 * still `revision`. */
const revisionFence = (
  record: StoredTaxAssessment,
  revision: number,
): SqlStatement =>
  taxAssessmentGuard(
    taxRevisionFence(record.bookingGroup, revision, record.attendeeId),
  );

/** The transition that gives an order's newest tax the charges that `change`
 * makes from its current ones. */
const chargesChanged = (
  record: StoredTaxAssessment,
  change: (
    charges: readonly { gross: number }[],
  ) => readonly { gross: number }[],
): TaxTransition =>
  setTaxCharges(
    record.state,
    change(record.state.assessment.basis.charges),
    record.state.revision,
  );

/** Why a taxed charge cannot change. */
export type TaxedChargeRefusal = "changed" | "refunded";

/**
 * The writes that set a taxed charge to `gross`, or the reason it cannot
 * change. The ledger stays append-only: a new tax revision posts the
 * difference. The fence holds the revision that the operator's page showed,
 * so the whole batch aborts when that page is out of date.
 */
export const taxedChargeRevision = async (
  charge: TaxedCharge,
  gross: number,
  seenRevision: number,
  occurredAt: string,
): Promise<SqlStatement[] | "refunded"> => {
  const { record } = charge;
  if (record.state.kind === "refunded") return "refunded";
  const transition = chargesChanged(record, (charges) =>
    charges.map((current, at) =>
      at === charge.position ? { gross } : current,
    ),
  );
  const fence = revisionFence(record, seenRevision);
  return transition.kind === "unchanged"
    ? [fence]
    : [
        fence,
        ...(await reassessmentStatements(record, transition, occurredAt)),
      ];
};

/** A booking order that a new taxed charge can join. It holds the newest
 * stored tax, and the time of the first revision, when the booking was made. */
export type TaxedOrder = { openedAt: string; record: StoredTaxAssessment };

const activeTaxedOrders = (
  stored: readonly StoredTaxAssessment[],
): TaxedOrder[] => {
  const byOrder = Map.groupBy(stored, (record) => record.bookingGroup);
  return [...byOrder.values()].flatMap((revisions) => {
    const [firstRevision] = firstOf(revisions, "Empty tax revision group");
    const record = requireValue(revisions.at(-1), "Empty tax revision group");
    return record.state.kind === "active" &&
      record.state.assessment.policy.mode !== "none"
      ? [{ openedAt: firstRevision.occurredAt, record }]
      : [];
  });
};

/** The attendee's booking orders whose stored tax is active and charges tax. */
export const taxedOrdersPart = (attendeeId: number): PagePart<TaxedOrder[]> =>
  projectPart(taxAssessmentsPart([attendeeId]), activeTaxedOrders);

/**
 * The writes that add a taxed charge of `gross` to a booking order, at the
 * order's own policy. The new leg carries the whole charge, after any tax that
 * the price includes. Correction legs move every other amount. The new
 * revision row stores the charge at the next position.
 */
export const addedTaxedChargeStatements = async (
  record: StoredTaxAssessment,
  gross: number,
  occurredAt: string,
  postedBy: string,
): Promise<SqlStatement[]> => {
  const transition = chargesChanged(record, (charges) => [
    ...charges,
    { gross },
  ]);
  const position = record.state.assessment.basis.charges.length;
  const charged = requireValue(
    transition.after.assessment.charges[position],
    `Missing added tax charge at ${position}`,
  ).gross;
  const before = transition.before.assessment;
  return [
    revisionFence(record, record.state.revision),
    insertStatement(
      {
        amount: charged,
        destination: WRITEOFF,
        eventGroup: await taxRevisionGroup(
          record.bookingGroup,
          transition.after.revision,
        ),
        kind: MANUAL_ATTENDEE_CHARGE,
        occurredAt,
        postedBy,
        reference: await legReference(
          taxedChargeReferenceParts(record.bookingGroup, position),
        ),
        source: attendeeAccount(record.attendeeId),
      },
      occurredAt,
    ),
    // The leg above already holds the charge, so no correction repeats it.
    ...(await reassessmentStatements(
      record,
      {
        ...transition,
        before: {
          ...transition.before,
          assessment: {
            ...before,
            charges: [...before.charges, { gross: charged }],
          },
        },
      },
      occurredAt,
    )),
  ];
};
