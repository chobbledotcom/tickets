import {
  lineLabel,
  namesWithMissing,
  ticketAnswerName,
} from "#db/questions/line-answers.ts";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { AttendeeFormProps } from "#templates/admin/attendee-form/types.ts";
import { questionTextFlat } from "#templates/admin/questions.tsx";
import { textareaBody } from "#templates/components/textarea.tsx";

export const EditLineAnswers = ({ data }: AttendeeFormProps): JSX.Element => {
  const fields = data.lineAnswerFields;
  const listings = new Map(data.parentNamesById);
  for (const line of data.parsed.lines) {
    if (line.listing) listings.set(line.listing.id, line.listing.name);
  }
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
        const label = ticketAnswerName(
          { ...question, text: questionTextFlat(question.text) },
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
