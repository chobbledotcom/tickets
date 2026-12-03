/**
 * A taxed charge: an extra amount that a booking's stored tax counts. Its
 * ledger leg is an ordinary attendee charge, and its reference names the
 * booking order and the charge's position in that order's stored tax. That
 * reference is the only mark, so an untaxed charge can never pass for one.
 */

import { MANUAL_ATTENDEE_CHARGE } from "#accounting/manual-entries.ts";
import { legReference, type RefPart } from "#accounting/refs.ts";
import type { SqlStatement } from "#db/sql.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import { requireValue } from "#shared/required-value.ts";
import { reassessmentStatements } from "#shared/tax/corrections.ts";
import {
  readTaxAssessments,
  type StoredTaxAssessment,
  taxAssessmentGuard,
  taxRevisionFence,
} from "#shared/tax/store.ts";
import { reviseTaxCharge } from "#shared/tax/transitions.ts";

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
    : { gross: charges[position]!.gross, position, record };
};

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
  const transition = reviseTaxCharge(
    record.state,
    charge.position,
    gross,
    record.state.revision,
  );
  const fence = taxAssessmentGuard(
    taxRevisionFence(record.bookingGroup, seenRevision, record.attendeeId),
  );
  return transition.kind === "unchanged"
    ? [fence]
    : [
        fence,
        ...(await reassessmentStatements(record, transition, occurredAt)),
      ];
};
