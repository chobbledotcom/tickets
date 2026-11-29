import type { AttendeeStatus } from "#db/attendee-statuses.ts";
import type { SelectedQuestionAnswers } from "#db/question-types.ts";
import type { EditLineAnswerField } from "#routes/admin/attendee-form-answers.ts";
import type { ParsedAttendeeForm } from "#routes/admin/attendee-form-model.ts";
import type { BalanceNotice } from "#routes/admin/attendee-form-validation.ts";
import type { AttendeeLogisticsData } from "#routes/admin/attendee-logistics.ts";
import type { TaxSavePreview } from "#shared/tax/save.ts";
import type { Attendee } from "#types";

/** Everything the editable attendee form needs to render. */
export interface AttendeeFormTemplateData extends SelectedQuestionAnswers {
  attendee: Attendee | null;
  attendeeError: string | null;
  balanceNotice: BalanceNotice | null;
  dateError: string | null;
  formError: string | null;
  hasDailyListings: boolean;
  hasMixedTimings: boolean;
  /** True when a booking row of the attendee holds a listing answer. */
  holdsLineAnswers: boolean;
  lineAnswerFields: EditLineAnswerField[];
  lineWarnings: Map<number, string[]>;
  logistics?: AttendeeLogisticsData | undefined;
  mode: "create" | "edit";
  packageNamesById: Map<number, string>;
  parentNamesById: Map<number, string>;
  parsed: ParsedAttendeeForm;
  returnUrl?: string | undefined;
  saveError?: string | undefined;
  statuses: AttendeeStatus[];
  /** True when the site charges tax. A charge then offers a tax box. */
  taxEnabled: boolean;
  taxPreview?: TaxSavePreview;
  topWarnings: string[];
}

export type AttendeeFormProps = { data: AttendeeFormTemplateData };
