import {
  lineAnswerName,
  lineLabel,
  namesWithMissing,
} from "#db/questions/line-answers.ts";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";
import { flatText } from "#shared/flat-text.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { AttendeeFormProps } from "#templates/admin/attendee-form/types.ts";
import { textareaBody } from "#templates/components/textarea.tsx";

export const EditLineAnswers = ({ data }: AttendeeFormProps): JSX.Element => {
  const fields = data.lineAnswerFields;
  const listings = new Map([
    ...data.parentNamesById,
    ...data.parsed.lines.flatMap(({ listing }) =>
      listing ? [[listing.id, listing.name] as const] : [],
    ),
  ]);
  const names = {
    listings: namesWithMissing(
      listings,
      fields.map(({ slot }) => slot.parentListingId),
    ),
    packages: namesWithMissing(
      data.packageNamesById,
      fields.map(({ slot }) => slot.packageGroupId),
    ),
  };
  return (
    <>
      {fields.map(({ name, question, slot, text, unit }) => {
        const listing = lineLabel(slot, names);
        const date = slot.startAt?.slice(0, 10);
        const line =
          date === undefined
            ? listing
            : t("attendee_form.dated_line_answer", {
                date: formatDateLabel(date),
                listing,
              });
        const label = lineAnswerName(
          { ...question, text: flatText(question.text) },
          line,
          unit,
        );
        return (
          <label for={name}>
            {label}
            <textarea
              id={name}
              maxlength={MAX_TEXTAREA_LENGTH}
              name={name}
              rows={3}
            >
              {textareaBody(text)}
            </textarea>
          </label>
        );
      })}
    </>
  );
};
