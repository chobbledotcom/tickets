import {
  ATTENDEE,
  attendeeAccount,
  MODIFIER,
  REVENUE,
} from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import {
  balanceIn,
  countOf,
  foldOf,
  largestOf,
  ledgerLegs,
  oneAccount,
  touching,
} from "#accounting/projection-sql.ts";
import { LEDGER_ROW } from "#accounting/range.ts";
import { eventGroup } from "#accounting/refs.ts";
import { insertStatement, selectTransfersScope } from "#accounting/rows.ts";
import { queryBatchPrimary, queryOnePrimary } from "#db/client.ts";
import { and, coalesce, equal } from "#db/select/expression.ts";
import { parseTaxPolicy } from "#db/settings/tax.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { CLAIM_MIRROR } from "#payment/admit-move.ts";
import { balanceOf } from "#shared/ledger/project.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import { nowIso } from "#shared/now.ts";
import { assessTax } from "#shared/tax/assessment.ts";
import { taxCorrectionLegs } from "#shared/tax/corrections.ts";
import {
  readTaxAssessments,
  type StoredTaxAssessment,
  taxAssessmentGuard,
  taxRevisionFence,
  taxRevisionGroup,
  taxStateInsert,
} from "#shared/tax/store.ts";
import { reassessTax } from "#shared/tax/transitions.ts";
import { NO_TAX, type TaxBasisInput } from "#shared/tax/types.ts";

export type TaxSavePreview = {
  token: string;
  changed: boolean;
  beforeTax: number;
  afterTax: number;
  beforeBalance: number;
  afterBalance: number;
};
export type TaxSavePlan = {
  preview: TaxSavePreview;
  before: SqlStatement[];
  after: SqlStatement[];
};

const originalBasis = (legs: readonly Transfer[]): TaxBasisInput => ({
  lines: legs
    .filter((leg) => leg.kind === KIND.sale && leg.destination.type === REVENUE)
    .map((leg) => ({
      gross: leg.amount,
      listingId: Number(leg.destination.id),
    })),
  modifiers: legs
    .filter((leg) => leg.kind === KIND.modifier)
    .map((leg) => ({
      delta: leg.source.type === MODIFIER ? -leg.amount : leg.amount,
      modifierId: Number(
        leg.source.type === MODIFIER ? leg.source.id : leg.destination.id,
      ),
    })),
});

const addLegacyAssessments = (
  attendeeId: number,
  legs: readonly Transfer[],
  latest: Map<string, StoredTaxAssessment>,
): void => {
  const originals = Map.groupBy(
    legs.filter((leg) => leg.kind === KIND.sale || leg.kind === KIND.modifier),
    (leg) => leg.eventGroup,
  );
  for (const [bookingGroup, original] of originals) {
    if (latest.has(bookingGroup)) continue;
    const assessment = assessTax(originalBasis(original), NO_TAX);
    latest.set(bookingGroup, {
      attendeeId,
      bookingGroup,
      eventGroup: bookingGroup,
      occurredAt: original[0]!.occurredAt,
      state: {
        assessment,
        kind: legs.some((leg) => leg.reversesGroup === bookingGroup)
          ? "refunded"
          : "active",
        revision: 0,
      },
    });
  }
};

/** The attendee's ledger still holds what the save read: the same newest row,
 * the same count of rows, and the same balance. */
const ledgerUnchanged = (
  accountId: string,
  highWater: number,
  count: number,
  balance: number,
): SqlStatement => {
  const attendee = oneAccount(ATTENDEE, accountId);
  const rows = touching(attendee);
  return sql`(${ledgerLegs()
    .where(rows)
    .aggregate((leg) =>
      and(
        equal(
          coalesce(
            foldOf(
              largestOf(rows, (row) => row.id),
              leg,
              true,
            ),
            0,
          ),
          highWater,
        ),
        equal(foldOf(countOf(rows), leg, true), count),
        equal(foldOf(balanceIn(attendee), leg, true), balance),
      ),
    )})`;
};

/** Primary reads plus commit fences keep previews separate from authority. */
export const buildTaxSavePlan = async (
  attendeeId: number,
): Promise<TaxSavePlan> => {
  const stored = await readTaxAssessments([attendeeId]);
  const accountId = String(attendeeId);
  const legs = await selectTransfersScope(
    queryBatchPrimary,
    touching(oneAccount(ATTENDEE, accountId))(LEDGER_ROW),
  );
  const setting = await queryOnePrimary<{ value: string }>(
    sql`SELECT value FROM settings WHERE key = 'tax'`,
  );
  const rawPolicy = setting?.value ?? "";
  const policy = parseTaxPolicy(rawPolicy);
  const account = attendeeAccount(attendeeId);
  const latest = new Map(stored.map((record) => [record.bookingGroup, record]));
  const persisted = new Set(latest.keys());
  addLegacyAssessments(attendeeId, legs, latest);
  const beforeBalance = -balanceOf(account)(legs);
  const highWater = legs.reduce((last, leg) => Math.max(last, leg.id), 0);
  const token = await eventGroup([
    "tax-save",
    attendeeId,
    highWater,
    legs.length,
    beforeBalance,
    rawPolicy,
    JSON.stringify(
      stored.map((record) => [record.bookingGroup, record.state.revision]),
    ),
  ]);
  const before: SqlStatement[] = [
    taxAssessmentGuard(
      sql`COALESCE((SELECT value FROM settings WHERE key = 'tax'), '') = ${rawPolicy}`,
    ),
    taxAssessmentGuard(
      ledgerUnchanged(accountId, highWater, legs.length, -beforeBalance),
    ),
    taxAssessmentGuard(
      sql`(SELECT COUNT(*) FROM booking_tax_assessments AS assessment WHERE assessment.attendee_id = ${attendeeId}) = ${stored.length}`,
    ),
    taxAssessmentGuard(
      sql`NOT EXISTS (SELECT 1 FROM processed_payments AS payment WHERE payment.attendee_id = ${attendeeId} AND payment.protected_state = ${CLAIM_MIRROR})`,
    ),
  ];
  const after: SqlStatement[] = [];
  const occurredAt = nowIso();
  let beforeTax = 0;
  let afterTax = 0;
  let totalDelta = 0;
  let changed = false;
  for (const record of latest.values()) {
    before.push(
      taxAssessmentGuard(
        taxRevisionFence(
          record.bookingGroup,
          persisted.has(record.bookingGroup) ? record.state.revision : -1,
          record.attendeeId,
        ),
      ),
    );
    if (!persisted.has(record.bookingGroup))
      after.push(await taxStateInsert(record));
    if (record.state.kind === "refunded") continue;
    const transition = reassessTax(record.state, policy, record.state.revision);
    beforeTax += record.state.assessment.taxAmount;
    afterTax += transition.after.assessment.taxAmount;
    totalDelta +=
      transition.after.assessment.total - record.state.assessment.total;
    if (transition.kind === "unchanged") continue;
    changed = true;
    const correction = await taxCorrectionLegs(
      attendeeId,
      record.bookingGroup,
      transition.after.revision,
      transition.before.assessment,
      transition.after.assessment,
      occurredAt,
      "system",
    );
    after.push(...correction.map((leg) => insertStatement(leg, occurredAt)));
    const revised: StoredTaxAssessment = {
      ...record,
      eventGroup: await taxRevisionGroup(
        record.bookingGroup,
        transition.after.revision,
      ),
      occurredAt,
      state: transition.after,
    };
    after.push(await taxStateInsert(revised));
  }
  return {
    after,
    before,
    preview: {
      afterBalance: beforeBalance + totalDelta,
      afterTax,
      beforeBalance,
      beforeTax,
      changed,
      token,
    },
  };
};

/** The save plan, or null when the tax changes and `confirmedToken` is not the
 *  token of the preview that showed the change. A caller with no preview to
 *  confirm passes null. */
export const confirmedTaxSavePlanOrNull = async (
  attendeeId: number,
  confirmedToken: string | null,
): Promise<TaxSavePlan | null> => {
  const plan = await buildTaxSavePlan(attendeeId);
  return plan.preview.changed && plan.preview.token !== confirmedToken
    ? null
    : plan;
};
