import { eventGroup } from "#accounting/refs.ts";
import type { TxScope } from "#db/client.ts";
import { encoded } from "#db/codecs/decode.ts";
import { projectPageRows, readPart } from "#db/fill-together.ts";
import { abortUnless } from "#db/guarded-writes.ts";
import { notNullGuardFailureAt } from "#db/query.ts";
import { among, type Operand } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import { mapSequential } from "#fp";
import { refundTax, type TaxState } from "#shared/tax/transitions.ts";
import type { TaxAssessment } from "#shared/tax/types.ts";

export type StoredTaxAssessment = {
  bookingGroup: string;
  attendeeId: number;
  eventGroup: string;
  occurredAt: string;
  state: TaxState;
};

/** A pre-VAT booking has no assessment until its first explicit save. */
export const taxAssessmentsPart = (attendeeIds: readonly number[]) =>
  projectPageRows(
    from(tables.booking_tax_assessments)
      .where((assessment) => among(assessment.attendeeId, attendeeIds))
      .sortedBy("bookingGroup", "revision")
      .pick(
        "assessment",
        "attendeeId",
        "bookingGroup",
        "eventGroup",
        "occurredAt",
        "revision",
        "state",
      ),
    (rows): StoredTaxAssessment[] =>
      rows.map(({ assessment, revision, state, ...stored }) => ({
        ...stored,
        state: { assessment, kind: state, revision },
      })),
    () => true,
  );

export const readTaxAssessments = (attendeeIds: readonly number[]) =>
  readPart(taxAssessmentsPart(attendeeIds));

export const taxRevisionGroup = (
  bookingGroup: string,
  revision: number,
): Promise<string> => eventGroup(["tax-assessment", bookingGroup, revision]);

/** A failed condition aborts the whole domain-and-ledger batch. */
export const taxAssessmentGuard = abortUnless(
  sql`booking_tax_assessments (booking_group)`,
  sql`NULL`,
);

/** A legacy order must still have no assessment when its first save commits. */
export const taxRevisionFence = (
  { bookingGroup, attendeeId, state }: StoredTaxAssessment,
  persisted = true,
): SqlStatement =>
  taxAssessmentGuard(
    sql`COALESCE((SELECT MAX(assessment.revision)
                    FROM booking_tax_assessments AS assessment
                   WHERE assessment.booking_group = ${bookingGroup}
                     AND assessment.attendee_id = ${attendeeId}), -1) = ${persisted ? state.revision : -1}`,
  );

export const taxStateInsert = async (
  record: StoredTaxAssessment,
): Promise<SqlStatement> =>
  insertInto(
    tables.booking_tax_assessments,
    await encoded(tables.booking_tax_assessments, {
      assessment: record.state.assessment,
      attendeeId: record.attendeeId,
      bookingGroup: record.bookingGroup,
      eventGroup: record.eventGroup,
      occurredAt: record.occurredAt,
      revision: record.state.revision,
      state: record.state.kind,
    }),
  );

/** The row of a booking's next tax revision. */
export const taxRevisionInsert = async (
  record: StoredTaxAssessment,
  state: TaxState,
  occurredAt: string,
): Promise<SqlStatement> =>
  taxStateInsert({
    ...record,
    eventGroup: await taxRevisionGroup(record.bookingGroup, state.revision),
    occurredAt,
    state,
  });

export const initialTaxAssessmentStatement = async (
  bookingGroup: string,
  assessment: TaxAssessment,
  occurredAt: string,
  attendeeId: Operand<number>,
): Promise<SqlStatement> =>
  insertInto(tables.booking_tax_assessments, {
    ...(await encoded(tables.booking_tax_assessments, {
      assessment,
      bookingGroup: bookingGroup,
      eventGroup: bookingGroup,
      occurredAt: occurredAt,
      revision: 0,
      state: "active",
    })),
    attendeeId: attendeeId,
  });

export const postInitialTaxAssessmentTx = async (
  tx: TxScope,
  attendeeId: number,
  bookingGroup: string,
  assessment: TaxAssessment,
  occurredAt: string,
): Promise<void> => {
  await tx.execute(
    await initialTaxAssessmentStatement(
      bookingGroup,
      assessment,
      occurredAt,
      attendeeId,
    ),
  );
};

export const taxRefundStatements = async (
  latest: readonly StoredTaxAssessment[],
  occurredAt: string,
): Promise<SqlStatement[]> =>
  (
    await mapSequential(async (record: StoredTaxAssessment) => {
      const state = refundTax(record.state, record.state.revision);
      return [
        taxRevisionFence(record),
        await taxRevisionInsert(record, state, occurredAt),
      ];
    })(latest.filter((record) => record.state.kind !== "refunded"))
  ).flat();

export const isTaxAssessmentConflict = notNullGuardFailureAt(
  "booking_tax_assessments.booking_group",
);

/** The work's result, or `onConflict` when a tax guard refused its batch. Any
 * other failure throws. */
export const onTaxConflict = <T, R>(
  work: Promise<T>,
  onConflict: R,
): Promise<T | R> =>
  work.catch((error: unknown) => {
    if (isTaxAssessmentConflict(error)) return onConflict;
    throw error;
  });
