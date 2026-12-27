// effects: pure
/** The warnings box above the attendee page tabs. It looks like a system note
 * but has no "×": a warning goes away only when the booking changes. */

import type { LineAnswerRow } from "#features/admin/attendee-line-answers.ts";
import type {
  AttendeePageWarnings,
  AttendeeWarning,
  WarningsByAttendee,
} from "#features/admin/attendee-warnings.ts";
import { t } from "#i18n";
import { adminRecordPath } from "#shared/admin-surface.ts";
import type { KindAnswers } from "#shared/fp-bind.ts";
import { withReturnUrl } from "#shared/return-url-field.tsx";
import {
  AttendeeAlertsSummary,
  type SummaryWords,
} from "#templates/admin/attendee-notes.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";

/** What the page knows besides the warning itself. */
type WarningPage = {
  attendeeId: number;
  hiddenAnswers: readonly LineAnswerRow[];
  /** The tab that an action from a warning returns to. */
  returnUrl: string;
};

/** Dispatch one warning through an exhaustive table keyed by its kind. */
const forWarning = <Result, Context = void>(
  table: KindAnswers<AttendeeWarning, Result, Context>,
  warning: AttendeeWarning,
  context: Context,
): Result =>
  (table[warning.kind] as (item: AttendeeWarning, ctx: Context) => Result)(
    warning,
    context,
  );

/** The words of one warning. */
const WARNING_MESSAGES: KindAnswers<AttendeeWarning, string> = {
  hidden_answers: ({ count }) =>
    t("attendee_warnings.hidden_answers", { count }),
  parent_without_child: ({ children, parent }) =>
    t("attendee_warnings.parent_without_child", {
      children: children.join(", "),
      parent,
    }),
  plan_without_site: ({ listings }) =>
    t("attendee_warnings.plan_without_site", { listings: listings.join(", ") }),
};

/** Each hidden answer: what it answers, and the answer. */
export const HiddenAnswerList = ({
  answers,
}: {
  answers: readonly LineAnswerRow[];
}): JSX.Element => (
  <ul>
    {answers.map(({ answer, name, notes }) => (
      <li>
        <strong>{name}</strong> {answer}
        {notes.map((note) => (
          <div class="muted small">{note}</div>
        ))}
      </li>
    ))}
  </ul>
);

/** What the attendee page shows under the words of one warning. */
const WARNING_DETAILS: KindAnswers<
  AttendeeWarning,
  JSX.Element | null,
  WarningPage
> = {
  hidden_answers: (_warning, { attendeeId, hiddenAnswers, returnUrl }) => (
    <>
      <HiddenAnswerList answers={hiddenAnswers} />
      <WritableOnly>
        <p>
          <a
            href={withReturnUrl(
              adminRecordPath("attendeeDeleteHiddenAnswers", attendeeId),
              returnUrl,
            )}
          >
            {t("attendee_warnings.delete_hidden_answers")}
          </a>
        </p>
      </WritableOnly>
    </>
  ),
  parent_without_child: () => null,
  plan_without_site: () => null,
};

const messageOf = (warning: AttendeeWarning): string =>
  forWarning(WARNING_MESSAGES, warning, undefined);

const detailOf = (
  warning: AttendeeWarning,
  page: WarningPage,
): JSX.Element | null => forWarning(WARNING_DETAILS, warning, page);

/** One alert for each warning. Renders nothing when there are none. */
export const AttendeeWarningsBox = ({
  attendeeId,
  hiddenAnswers,
  returnUrl,
  warnings,
}: AttendeePageWarnings & {
  attendeeId: number;
  returnUrl: string;
}): JSX.Element | null =>
  warnings.length === 0 ? null : (
    <section class="attendee-warnings">
      {warnings.map((warning) => (
        <div class="system-note system-note-alert" role="alert">
          <span class="system-note-tag">{t("attendee_warnings.tag")}</span>
          <p>{messageOf(warning)}</p>
          {detailOf(warning, { attendeeId, hiddenAnswers, returnUrl })}
        </div>
      ))}
    </section>
  );

/** The warnings summary above an attendee list: each listed attendee with
 * warnings, and the words of each warning. Each attendee shows every warning
 * of their attendee page, so a warning can be about another listing. */
export const AttendeeWarningsSummary = ({
  names,
  summary,
  warnings,
}: {
  names: Map<number, string>;
  summary: SummaryWords;
  warnings: WarningsByAttendee;
}): JSX.Element | null =>
  AttendeeAlertsSummary({
    alerts: warnings,
    names,
    render: (warning: AttendeeWarning) => (
      <div class="system-note">{messageOf(warning)}</div>
    ),
    summary,
  });
