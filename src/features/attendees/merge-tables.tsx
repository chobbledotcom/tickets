import { filter } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { formatCurrency } from "#shared/currency.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { prefixedBoxName } from "#shared/forms/prefixed-name.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
  AttendeeMergeDiffAnswerItem,
  AttendeeMergeDiffBookingItem,
  AttendeeMergeDiffPiiField,
} from "#shared/merge/attendee-merge-types.ts";
import {
  bookingConflictLabel,
  hasBookingConflicts,
  itemBookingKey,
  nonConflictAnswerLabel,
} from "#shared/merge/diff-rules.ts";
import { requireValue } from "#shared/required-value.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import {
  defineTable,
  type TableDefinition,
} from "#shared/tables/definition.ts";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import {
  RadioOption,
  type RadioOptionProps,
} from "#templates/components/radio-option.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

const MergeRadioOption = ({
  children,
  ...option
}: RadioOptionProps): JSX.Element => (
  <RadioOption {...option}> {children}</RadioOption>
);

const DecisionTable = <TRow,>({
  heading,
  rows,
  table,
}: {
  heading: string;
  rows: readonly TRow[];
  table: TableDefinition<TRow>;
}): JSX.Element => (
  <AdminFieldset legend={heading}>{renderTable(table, rows)}</AdminFieldset>
);

const renderFieldValue = (value: string, multiline: boolean): Child =>
  multiline ? (
    <span style="white-space:pre-wrap">{value || "—"}</span>
  ) : (
    value || "—"
  );

type DecisionProps = {
  diff: AttendeeMergeDiff;
  choices?: AttendeeMergeDecisionInput | undefined;
  sourceName: string;
  targetName: string;
};

const MergePiiDecisionTable = ({
  diff,
  choices,
  sourceName,
  targetName,
}: DecisionProps): JSX.Element => (
  <DecisionTable
    heading={t("attendee_form.details_heading")}
    rows={diff.piiFields}
    table={defineTable<AttendeeMergeDiffPiiField>([
      {
        cell: (field) => field.label,
        header: () => t("admin.attendees.field"),
        rowHeader: true,
      },
      {
        cell: (field) => (
          <MergeRadioOption
            checked={field.same || choices?.pii[field.field] !== "source"}
            name={prefixedBoxName("pii", field.field)}
            value="target"
          >
            {renderFieldValue(field.targetValue, field.multiline)}
          </MergeRadioOption>
        ),
        header: t("admin.attendees.merge_keep_current", { name: targetName }),
      },
      {
        cell: (field) =>
          field.same ? (
            <span class="muted">{t("admin.attendees.merge_same")}</span>
          ) : (
            <MergeRadioOption
              checked={choices?.pii[field.field] === "source"}
              name={prefixedBoxName("pii", field.field)}
              value="source"
            >
              {renderFieldValue(field.sourceValue, field.multiline)}
            </MergeRadioOption>
          ),
        header: t("admin.attendees.merge_use_source", { name: sourceName }),
      },
    ])}
  />
);

const answerQuestionColumn: TableColumn<AttendeeMergeDiffAnswerItem> = {
  cell: (item) => item.questionText,
  header: () => t("terms.question"),
  rowHeader: true,
};

const automaticAnswerTable = defineTable<AttendeeMergeDiffAnswerItem>([
  answerQuestionColumn,
  translatedTableColumn("common.status", (item) => {
    const { answer, from } = nonConflictAnswerLabel(item);
    return (
      <span class="muted">
        {t("admin.attendees.merge_answer_kept", { answer, from })}
      </span>
    );
  }),
]);

const conflictAnswerColumns = ({
  targetName,
  sourceName,
  choices,
}: DecisionProps): TableColumn<AttendeeMergeDiffAnswerItem>[] => {
  const choiceColumn = (
    value: "source" | "clear",
    header: Child,
    label: (item: AttendeeMergeDiffAnswerItem) => Child,
  ): TableColumn<AttendeeMergeDiffAnswerItem> => ({
    cell: (item) => (
      <MergeRadioOption
        checked={choices?.answers[item.questionId] === value}
        name={`answer${item.questionId}`}
        value={value}
      >
        {label(item)}
      </MergeRadioOption>
    ),
    header,
  });
  return [
    answerQuestionColumn,
    {
      cell: (item) => (
        <MergeRadioOption
          checked={(choices?.answers[item.questionId] ?? "target") === "target"}
          name={`answer${item.questionId}`}
          value="target"
        >
          {requireValue(
            item.targetAnswerText,
            "Conflict answer missing target text",
          )}
        </MergeRadioOption>
      ),
      header: t("admin.attendees.merge_keep_answer", { name: targetName }),
    },
    choiceColumn(
      "source",
      t("admin.attendees.merge_use_answer", { name: sourceName }),
      (item) =>
        requireValue(
          item.sourceAnswerText,
          "Conflict answer missing source text",
        ),
    ),
    choiceColumn("clear", t("admin.attendees.th_clear"), () =>
      t("admin.attendees.merge_no_answer"),
    ),
  ];
};

const MergeAnswersDecisionTable = (
  props: DecisionProps,
): JSX.Element | null => {
  const { diff } = props;
  if (diff.answerItems.length === 0) return null;
  const automaticAnswers = filter(
    (item: AttendeeMergeDiffAnswerItem) => !item.conflict,
  )(diff.answerItems);
  const conflicts = filter(
    (item: AttendeeMergeDiffAnswerItem) => item.conflict,
  )(diff.answerItems);
  return (
    <AdminFieldset legend={t("admin.attendees.custom_question_answers")}>
      {automaticAnswers.length > 0 &&
        renderTable(automaticAnswerTable, automaticAnswers)}
      {conflicts.length > 0 &&
        renderTable(defineTable(conflictAnswerColumns(props)), conflicts)}
    </AdminFieldset>
  );
};

const BreakRadio = (props: RadioOptionProps): JSX.Element => (
  <>
    <br />
    <MergeRadioOption {...props} />
  </>
);

const bookingDateLabel = (item: AttendeeMergeDiffBookingItem): string =>
  item.startAt
    ? formatDateRangeLabel(item.startAt, item.sourceBooking.end_at)
    : "—";

const bookingStatus = (item: AttendeeMergeDiffBookingItem): JSX.Element => {
  if (item.conflictClass === "moveable") {
    return <span class="muted">{t("admin.attendees.merge_will_move")}</span>;
  }
  const targetBooking = item.targetBooking;
  if (targetBooking === null) {
    throw new Error(
      `Missing target booking for ${item.conflictClass} merge conflict on listing ${item.listingId}`,
    );
  }
  const conflictLabel = bookingConflictLabel(item);
  return (
    <>
      <strong>{conflictLabel}</strong>{" "}
      {t("admin.attendees.merge_booking_quantities", {
        source: item.sourceBooking.quantity,
        target: targetBooking.quantity,
      })}
    </>
  );
};

const bookingChoice = (
  item: AttendeeMergeDiffBookingItem,
  choices: DecisionProps["choices"],
): JSX.Element | null => {
  if (item.conflictClass === "moveable") return null;
  const key = itemBookingKey(item);
  const name = `booking${key}`;
  const booking = choices?.bookings[key] ?? "keep_target";
  const money = choices?.money[key];
  const moneyAtStake = Math.max(item.sourceSaleAmount, item.targetSaleAmount);
  return (
    <>
      <RadioOption
        checked={booking === "keep_target"}
        name={name}
        value="keep_target"
      >
        {" "}
        {t("admin.attendees.merge_keep_booking")}
      </RadioOption>
      <BreakRadio
        checked={booking === "take_source"}
        name={name}
        value="take_source"
      >
        {t("admin.attendees.merge_use_booking")}
      </BreakRadio>
      <BreakRadio
        checked={booking === "skip_source"}
        name={name}
        value="skip_source"
      >
        {t("admin.attendees.merge_skip_booking")}
      </BreakRadio>
      {moneyAtStake > 0 && (
        <div class="merge-money-decision">
          <p class="muted">
            <strong>{t("attendee_form.merge_discarded_payment_label")}</strong>{" "}
            {t("admin.attendees.merge_payment_choice", {
              current: formatCurrency(item.targetSaleAmount),
              source: formatCurrency(item.sourceSaleAmount),
            })}
          </p>
          <RadioOption
            checked={money === "credit"}
            name={`money${key}`}
            value="credit"
          >
            {" "}
            {t("admin.attendees.merge_keep_credit")}
          </RadioOption>
          <BreakRadio
            checked={money === "writeoff"}
            name={`money${key}`}
            value="writeoff"
          >
            {t("admin.attendees.merge_write_off")}
          </BreakRadio>
        </div>
      )}
    </>
  );
};

const bookingColumns = (
  hasConflicts: boolean,
  choices: DecisionProps["choices"],
): TableColumn<AttendeeMergeDiffBookingItem>[] => [
  translatedTableColumn("terms.listing", (item) =>
    t("admin.attendees.merge_listing_number", { id: item.listingId }),
  ),
  translatedTableColumn("common.date", bookingDateLabel),
  translatedTableColumn(
    "admin.attendees.source_qty",
    (item) => item.sourceBooking.quantity,
  ),
  translatedTableColumn("common.status", bookingStatus),
  ...(hasConflicts
    ? [
        translatedTableColumn(
          "admin.attendees.decision",
          (item: AttendeeMergeDiffBookingItem) => bookingChoice(item, choices),
        ),
      ]
    : []),
];

const MergeBookingsDecisionTable = ({
  diff,
  choices,
}: DecisionProps): JSX.Element => {
  const hasConflicts = hasBookingConflicts(diff.bookingItems);
  return (
    <DecisionTable
      heading={t("admin.attendees.listing_registrations")}
      rows={diff.bookingItems}
      table={defineTable(bookingColumns(hasConflicts, choices))}
    />
  );
};

/** Render every choice needed to merge one attendee into another. */
export const MergeDecisionTables = (props: DecisionProps): JSX.Element => (
  <>
    <MergePiiDecisionTable {...props} />
    <MergeAnswersDecisionTable {...props} />
    <MergeBookingsDecisionTable {...props} />
  </>
);
