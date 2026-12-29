// effects: pure
import { isServicing } from "#db/attendees/kind.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import type { AttendeeColumnKey } from "#shared/tables/configurable.ts";
import type { TableLayout } from "#shared/tables/layout.ts";
import { renderTable } from "#templates/components/table.tsx";
import { attendeeTable } from "./columns.tsx";
import { createStatusRenderer } from "./status.tsx";
import type { AttendeeColumnOpts, AttendeeTableOptions } from "./types.ts";
import {
  buildAnswerMaps,
  hiddenAttendeeColumnKeys,
  sortAttendeeRows,
} from "./values.ts";

const buildColumnOptions = (
  options: AttendeeTableOptions,
): AttendeeColumnOpts => {
  const questionData =
    options.questionData && options.questionData.questions.length > 0
      ? options.questionData
      : undefined;
  const answerMaps = buildAnswerMaps(questionData?.questions ?? []);
  return {
    adminLinks: options.adminLinks ?? true,
    allowedDomain: options.allowedDomain,
    ...answerMaps,
    phonePrefix: options.phonePrefix || "44",
    questionData,
    renderStatus: createStatusRenderer(options),
  };
};

/** Render the unified attendee table. */
export const AttendeeTable = (options: AttendeeTableOptions): JSX.Element => {
  const rows = options.presorted
    ? options.rows
    : sortAttendeeRows(options.rows);
  const layout: TableLayout<AttendeeColumnKey> =
    options.columnLayout ?? settingsRead.attendeeColumnLayout;
  return renderTable(attendeeTable, rows, {
    columnKeys: layout.columnKeys,
    context: buildColumnOptions(options),
    empty: options.emptyMessage ?? t("admin.attendee_table.no_attendees"),
    filters: layout.filters,
    hiddenKeys: hiddenAttendeeColumnKeys(rows, options),
    rowAttrs: (row) =>
      isServicing(row.attendee.kind)
        ? { class: "servicing-event", "data-servicing": "true" }
        : {},
  });
};
