// effects: pure
/**
 * The records that keep trigger-maintained running totals, declared once.
 * Each owner names its fields, its recalculate route, its nav route, and
 * the catalog prefix of its own copy. The running-totals section, the drift
 * notice, and the recalculate page are one function each over this table.
 */

import type { AggregateRecalculation } from "#db/common-schema.ts";
import type { ListingAggregateField } from "#db/listings/aggregates.ts";
import type { Answer, QuestionWithAnswers } from "#db/question-types.ts";
import type { AnswerAggregateField } from "#db/questions/aggregates.ts";
import type { ModifierAggregateField } from "#features/modifiers/db.ts";
import { t } from "#i18n";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPath, adminRecordPath } from "#shared/admin-surface/index.ts";
import type { Field } from "#shared/forms/field.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { recordName } from "#templates/admin/delete-page.tsx";
import {
  driftedRowItems,
  type ExpectedActualItem,
  ExpectedActualNotice,
  ExpectedActualTableRow,
} from "#templates/admin/expected-actual.tsx";
import { adminRecalculatePage } from "#templates/admin/recalculate.tsx";
import { recalculateRowsFor } from "#templates/admin/recalculate-rows.ts";
import {
  type RunningTotalsConfig,
  RunningTotalsFieldset,
} from "#templates/components/aggregate-sections.tsx";
import {
  getAnswerAggregateFields,
  getListingAggregateFields,
  getModifierAggregateFields,
} from "#templates/fields/aggregate.ts";
import type { AdminSession, ListingWithCount, Modifier } from "#types";

/** The record each owner's totals belong to. */
type AggregateRecords = {
  answer: { answer: Answer; question: QuestionWithAnswers };
  listing: ListingWithCount;
  modifier: Modifier;
};

/** The running-total columns each owner can repair. */
type AggregateFieldNames = {
  answer: AnswerAggregateField;
  listing: ListingAggregateField;
  modifier: ModifierAggregateField;
};

type AggregateOwner = keyof AggregateRecords;

type AggregateSnapshot<Owner extends AggregateOwner> = AggregateRecalculation<
  AggregateFieldNames[Owner]
>;

type AggregateOwnerSpec<Owned> = {
  route: AdminDestinationId;
  /** The catalog prefix of the owner's own copy: the legend, the note, the
   *  drift-notice text, and the recalculate page description. */
  copyPrefix: string;
  fields: () => Field[];
  name: (record: Owned) => string;
  recalculatePath: (record: Owned) => string;
};

const namedOwner = (
  route: AdminDestinationId,
  recalculate: "listingRecalculate" | "modifierRecalculate",
  copyPrefix: string,
  fields: () => Field[],
): AggregateOwnerSpec<{ id: number; name: string }> => ({
  copyPrefix,
  fields,
  name: recordName,
  recalculatePath: (record) => adminRecordPath(recalculate, record.id),
  route,
});

const AGGREGATE_OWNERS: {
  [Owner in AggregateOwner]: AggregateOwnerSpec<AggregateRecords[Owner]>;
} = {
  answer: {
    copyPrefix: "questions.edit_answer",
    fields: getAnswerAggregateFields,
    name: ({ answer }) => answer.text,
    recalculatePath: ({ answer, question }) =>
      adminPath("answerRecalculate", { answerId: answer.id, id: question.id }),
    route: "answerRecalculate",
  },
  listing: namedOwner(
    "home",
    "listingRecalculate",
    "listings_table",
    getListingAggregateFields,
  ),
  modifier: namedOwner(
    "modifierRecalculate",
    "modifierRecalculate",
    "modifiers",
    getModifierAggregateFields,
  ),
};

const ownerSpec = <Owner extends AggregateOwner>(
  owner: Owner,
): AggregateOwnerSpec<AggregateRecords[Owner]> => AGGREGATE_OWNERS[owner];

/** Stored against recounted values for each of the owner's columns. */
const ownerRows = <Owner extends AggregateOwner>(
  owner: Owner,
  snapshot: AggregateSnapshot<Owner>,
) =>
  recalculateRowsFor<AggregateFieldNames[Owner]>(ownerSpec(owner).fields)(
    snapshot,
  );

/** The owner's columns whose stored value no longer matches the recount. */
export const aggregateDrift = <Owner extends AggregateOwner>(
  owner: Owner,
  snapshot: AggregateSnapshot<Owner>,
): ExpectedActualItem[] => driftedRowItems(ownerRows(owner, snapshot));

/** The recalculate route is a write, blocked in read-only mode, so no link
 *  goes there in that mode. */
const recalculateHrefOrNull = <Owner extends AggregateOwner>(
  owner: Owner,
  record: AggregateRecords[Owner],
): string | null =>
  isReadOnly() ? null : ownerSpec(owner).recalculatePath(record);

/** The drifted totals and the copy that explains them. A notice with no
 *  action href shows no "fix it" link. */
type AggregateMismatch = {
  actionHref: string | null;
  copyPrefix: string;
  items: ExpectedActualItem[];
};

const mismatchNotice = ({
  actionHref,
  copyPrefix,
  items,
}: AggregateMismatch): Parameters<typeof ExpectedActualNotice>[0] => ({
  ...(actionHref === null
    ? {}
    : {
        actionHref,
        actionLabel: t(`${copyPrefix}.running_totals_error_action`),
      }),
  explanation: t(`${copyPrefix}.running_totals_error_explanation`),
  items,
  title: t(`${copyPrefix}.running_totals_error_title`),
});

/** The drift notice for one record, with a link to its recalculate page. */
export const ownerMismatch = <Owner extends AggregateOwner>(
  owner: Owner,
  record: AggregateRecords[Owner],
  snapshot: AggregateSnapshot<Owner>,
): AggregateMismatch => ({
  actionHref: recalculateHrefOrNull(owner, record),
  copyPrefix: ownerSpec(owner).copyPrefix,
  items: aggregateDrift(owner, snapshot),
});

/** The drift notice as a labelled row of a detail table. */
export const AggregateMismatchRow = (
  mismatch: AggregateMismatch,
): JSX.Element | null =>
  ExpectedActualTableRow({
    header: t("aggregates.running_total_check"),
    notice: mismatchNotice(mismatch),
  });

/** The editable running totals on an owner's edit page. With a snapshot, the
 *  drift notice leads the section. */
export const RunningTotalsSection = <Owner extends AggregateOwner>({
  owner,
  record,
  snapshot,
  values,
}: {
  owner: Owner;
  record: AggregateRecords[Owner];
  snapshot?: AggregateSnapshot<Owner> | undefined;
  values: RunningTotalsConfig["values"];
}): JSX.Element => {
  const spec = ownerSpec(owner);
  return (
    <RunningTotalsFieldset
      config={{
        fields: spec.fields(),
        legend: t(`${spec.copyPrefix}.running_totals`),
        note: t(`${spec.copyPrefix}.running_totals_note`),
        recalculateHref: spec.recalculatePath(record),
        recalculateLabel: t("aggregates.recalculate_link"),
        values,
      }}
    >
      {snapshot &&
        ExpectedActualNotice(
          mismatchNotice(ownerMismatch(owner, record, snapshot)),
        )}
    </RunningTotalsFieldset>
  );
};

/** The page that compares an owner's stored totals with the recount and
 *  replaces the ones the operator ticks. */
export const aggregateRecalculatePage =
  <Owner extends AggregateOwner>(owner: Owner) =>
  (
    record: AggregateRecords[Owner],
    snapshot: AggregateSnapshot<Owner>,
    session: AdminSession,
    error?: string,
    success?: string,
  ): string => {
    const spec = ownerSpec(owner);
    return adminRecalculatePage({
      action: spec.recalculatePath(record),
      currentLabel: t("aggregates.recalculate_current"),
      description: t(`${spec.copyPrefix}.recalculate_description`),
      error,
      recalculatedLabel: t("aggregates.recalculate_from_attendees"),
      route: spec.route,
      rows: ownerRows(owner, snapshot),
      session,
      submitLabel: t("aggregates.recalculate_save"),
      success,
      title: t("aggregates.recalculate_title", { name: spec.name(record) }),
    });
  };
