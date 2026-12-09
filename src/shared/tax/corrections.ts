import {
  attendeeAccount,
  modifierAccount,
  revenueAccount,
  TAX_VAT,
  WRITEOFF,
} from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { legReference } from "#accounting/refs.ts";
import { insertStatement } from "#accounting/rows.ts";
import { signedLegParts } from "#accounting/signed-leg.ts";
import type { SqlStatement } from "#db/sql.ts";
import type { AccountRef, TransferInput } from "#shared/ledger/types.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type StoredTaxAssessment,
  taxRevisionGroup,
  taxRevisionInsert,
} from "#shared/tax/store.ts";
import type { TaxTransition } from "#shared/tax/transitions.ts";
import type { TaxAssessment } from "#shared/tax/types.ts";

/** Each delta changes the assessment, not cash or the original booking event.
 * A taxable charge posts to the write-off account, as its own leg did. Its
 * correction keeps the `adjustment` kind and names the charge by position. */
export const taxCorrectionLegs = async (
  attendeeId: number,
  bookingGroup: string,
  revision: number,
  before: TaxAssessment,
  after: TaxAssessment,
  occurredAt: string,
  postedBy: string,
): Promise<TransferInput[]> => {
  const attendee = attendeeAccount(attendeeId);
  const group = await taxRevisionGroup(bookingGroup, revision);
  const keyedDeltas = <Item>(
    afterItems: readonly Item[],
    beforeItems: readonly Item[],
    idOf: (item: Item) => number,
    amountOf: (item: Item) => number,
    accountOf: (id: number) => AccountRef,
    kind: string,
  ) =>
    afterItems.map((item, index) => ({
      account: accountOf(idOf(item)),
      delta:
        amountOf(item) -
        amountOf(
          requireValue(beforeItems[index], `Missing before item at ${index}`),
        ),
      key: String(idOf(item)),
      kind,
    }));
  const deltas = [
    ...keyedDeltas(
      after.lines,
      before.lines,
      (line) => line.listingId,
      (line) => line.gross,
      revenueAccount,
      KIND.taxSale,
    ),
    ...after.charges.map((charge, index) => ({
      account: WRITEOFF,
      delta:
        charge.gross -
        requireValue(before.charges[index], `Missing before charge at ${index}`)
          .gross,
      key: `charge-${index}`,
      kind: KIND.adjustment,
    })),
    ...keyedDeltas(
      after.modifiers,
      before.modifiers,
      (modifier) => modifier.modifierId,
      (modifier) => modifier.delta,
      modifierAccount,
      KIND.taxModifier,
    ),
    {
      account: TAX_VAT,
      delta: after.taxAmount - before.taxAmount,
      key: TAX_VAT.id,
      kind: KIND.vat,
    },
  ];
  return Promise.all(
    deltas
      .filter(({ delta }) => delta !== 0)
      .map(async ({ account, delta, key, kind }) => ({
        ...signedLegParts(account, attendee)(delta),
        eventGroup: group,
        kind,
        occurredAt,
        postedBy,
        reference: await legReference([
          "tax-assessment",
          bookingGroup,
          revision,
          kind,
          key,
        ]),
      })),
  );
};

/** The writes of an accepted reassessment: the correction legs, then the row
 * of the new revision. */
export const reassessmentStatements = async (
  record: StoredTaxAssessment,
  transition: TaxTransition,
  occurredAt: string,
): Promise<SqlStatement[]> => {
  const legs = await taxCorrectionLegs(
    record.attendeeId,
    record.bookingGroup,
    transition.after.revision,
    transition.before.assessment,
    transition.after.assessment,
    occurredAt,
    "system",
  );
  return [
    ...legs.map((leg) => insertStatement(leg, occurredAt)),
    await taxRevisionInsert(record, transition.after, occurredAt),
  ];
};
