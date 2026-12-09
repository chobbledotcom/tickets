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
import type { SqlStatement } from "#db/sql.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { reassessmentStatements } from "#shared/tax/corrections.ts";
import {
  readTaxAssessments,
  type StoredTaxAssessment,
  taxAssessmentGuard,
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

/** The taxed charge that a Ledger entry is, or null when the entry is not one.
 * Most entries are not, so null is the expected answer for them. */
export const taxedChargeOrNull = async (
  transfer: Transfer,
): Promise<TaxedCharge | null> => {
  if (transfer.kind !== MANUAL_ATTENDEE_CHARGE) return null;
  const stored = await readTaxAssessments([Number(transfer.source.id)]);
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

/** The attendee's booking orders whose stored tax is active and charges tax. */
export const taxedOrders = async (
  attendeeId: number,
): Promise<TaxedOrder[]> => {
  const byOrder = Map.groupBy(
    await readTaxAssessments([attendeeId]),
    (record) => record.bookingGroup,
  );
  return [...byOrder.values()].flatMap((revisions) => {
    const [firstRevision] = firstOf(
      revisions,
      "taxedOrders: empty revision group",
    );
    const record = requireValue(
      revisions.at(-1),
      "taxedOrders: empty revision group",
    );
    return record.state.kind === "active" &&
      record.state.assessment.policy.mode !== "none"
      ? [{ openedAt: firstRevision.occurredAt, record }]
      : [];
  });
};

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
