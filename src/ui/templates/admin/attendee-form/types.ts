// effects: pure

import type { SelectedQuestionAnswers } from "#db/question-types.ts";
import type { EditLineAnswerField } from "#features/admin/attendee-form-answers.ts";
import type { ParsedAttendeeForm } from "#features/admin/attendee-form-model.ts";
import type { BalanceNotice } from "#features/admin/attendee-form-validation.ts";
import type { AttendeeLogisticsData } from "#features/logistics/attendee-logistics.ts";
import type { AttendeeStatus } from "#features/statuses/db.ts";
import type { TaxSavePreview } from "#shared/tax/save.ts";
import type { TaxPolicy } from "#shared/tax/types.ts";
import type { Attendee } from "#types";

/** Everything the editable attendee form needs to render. */
export interface AttendeeFormTemplateData extends SelectedQuestionAnswers {
  attendee: Attendee | null;
  attendeeError: string | null;
  balanceNotice: BalanceNotice | null;
  /** The site currency code, which the running total formats with. */
  currency: string;
  dateError: string | null;
  formError: string | null;
  /** The guide video for the standalone create form. Edit has no link. */
  guideVideoUrl?: string | undefined;
  hasDailyListings: boolean;
  hasMixedTimings: boolean;
  /** True when a booking row of the attendee holds a listing answer. */
  holdsLineAnswers: boolean;
  lineAnswerFields: EditLineAnswerField[];
  lineWarnings: Map<number, string[]>;
  logistics?: AttendeeLogisticsData | undefined;
  mixedTimingsReplacing?: boolean;
  mode: "create" | "edit";
  packageNamesById: Map<number, string>;
  parentNamesById: Map<number, string>;
  parsed: ParsedAttendeeForm;
  returnUrl?: string | undefined;
  saveError?: string | undefined;
  statuses: AttendeeStatus[];
  /** The site's tax rule, which the create form's running total applies. */
  taxPolicy: TaxPolicy;
  taxPreview?: TaxSavePreview;
  topWarnings: string[];
}

export type AttendeeFormProps = { data: AttendeeFormTemplateData };
