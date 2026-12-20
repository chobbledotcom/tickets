// effects: pure
/**
 * The question detail page's content panels, rendered inside the entity-page
 * frame at /admin/questions/:id: the edit form, the answers section, and the
 * listings assignment. Splitting them out keeps the question templates file
 * under its length limit.
 */

import type { ListingOption } from "#db/listings/catalog.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import {
  answerTextForm,
  getQuestionTextForm,
} from "#routes/admin/settings/questions/forms.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { errorFlash } from "#templates/admin/admin-page.tsx";
import { answerLevelLabel } from "#templates/admin/answer-level.ts";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { CheckboxLabel } from "#templates/components/aggregate-sections.tsx";
import {
  LinkedItemsCheckboxes,
  toLinkedItemOptions,
} from "#templates/components/linked-items.tsx";
import { orderedChildSection } from "#templates/components/reorder-list.tsx";
import { SelectField } from "#templates/components/select-field.tsx";

/** Which listings a question applies to: the assign-to-listings form (or, in
 * read-only mode, the plain text of the assigned names). */
const QuestionListingAssignment = ({
  allListings,
  assignedListingIds,
  question,
}: {
  allListings: ListingOption[];
  assignedListingIds: Set<number>;
  question: QuestionWithAnswers;
}): JSX.Element => {
  if (allListings.length === 0) {
    return (
      <p>
        <em>{t("questions.no_listings")}</em>
      </p>
    );
  }
  const listingText = question.assignAll
    ? t("questions.all_listings")
    : allListings
        .filter((listing) => assignedListingIds.has(listing.id))
        .map((listing) => listing.name)
        .join(", ");
  if (isReadOnly()) {
    return <p>{listingText}</p>;
  }
  return (
    <AdminSaveForm
      action={`/admin/questions/${question.id}/listings`}
      id="question-listings"
      legend={t("terms.listings")}
      submitLabel={t("questions.save_listings")}
    >
      <LinkedItemsCheckboxes
        groups={[
          {
            label: t("terms.listings"),
            options: toLinkedItemOptions(allListings, assignedListingIds),
          },
        ]}
        heading={
          question.assignAll
            ? ({ type }) => t("questions.linked_all_listings", { type })
            : undefined
        }
        leading={
          <CheckboxLabel
            checked={question.assignAll || undefined}
            label={t("questions.assign_all_listings")}
            name="assignAll"
          />
        }
        name="listingIds"
      />
    </AdminSaveForm>
  );
};

/** The question's edit form: the text field and (for a choice question) the
 * display-type selector. The free-text type is locked because converting it
 * orphans any stored text answers. */
export const QuestionEditPanel = ({
  question,
  error,
  values,
}: {
  question: QuestionWithAnswers;
} & SubmittedValueProps): JSX.Element => (
  <>
    {errorFlash(error)}
    <WritableOnly>
      <AdminSaveForm
        action={`/admin/questions/${question.id}/edit`}
        legend={t("terms.question")}
        submitLabel={t("questions.edit.update")}
      >
        <Raw
          html={getQuestionTextForm().renderField(
            "text",
            values?.text ?? question.text,
          )}
        />
        <input name="answerLevel" type="hidden" value={question.answerLevel} />
        {question.displayType === "free_text" ? (
          // Free-text questions cannot become choice questions (a conversion
          // orphans any stored text answers), so lock the type.
          <input name="displayType" type="hidden" value="free_text" />
        ) : (
          <label>
            Display as
            <SelectField
              name="displayType"
              options={[
                { label: "Radio buttons", value: "radio" },
                { label: "Select box", value: "select" },
              ]}
              value={values?.displayType ?? question.displayType}
            />
          </label>
        )}
      </AdminSaveForm>
    </WritableOnly>
    {question.displayType === "free_text" && (
      <div class="prose">
        <p>
          <em>{t("questions.edit.free_text_note")}</em>
        </p>
        <p>
          {t("questions.edit.answer_level_note", {
            level: answerLevelLabel(question.answerLevel),
          })}
        </p>
      </div>
    )}
  </>
);

/** A choice question's answers: the add-answer form and the reorderable
 * count table. Renders nothing for a free-text question, which collects a
 * typed value and has no answers. */
export const QuestionAnswersSection = ({
  question,
  answerCounts,
}: {
  question: QuestionWithAnswers;
  answerCounts: Map<number, number>;
}): JSX.Element | null => {
  if (question.displayType === "free_text") return null;
  return orderedChildSection({
    addAction: `/admin/questions/${question.id}/answers`,
    addFormHtml: answerTextForm.render(),
    addFormId: "add-answer",
    addLabel: t("questions.edit.add_answer"),
    countHeader: t("questions.selected_column"),
    counts: answerCounts,
    emptyText: t("questions.edit.no_answers"),
    heading: t("questions.edit.answers_heading"),
    items: question.answers,
    labelHeader: t("questions.answer_column"),
    reorder: ORDERED_LISTS.answer.column(question.id),
  });
};

/** The listings a question applies to, as a heading plus the assignment
 * control. */
export const QuestionListingsSection = ({
  question,
  allListings,
  assignedListingIds,
}: {
  question: QuestionWithAnswers;
  allListings: ListingOption[];
  assignedListingIds: Set<number>;
}): JSX.Element => (
  <>
    <h2>{t("questions.assign_to_listings")}</h2>
    <QuestionListingAssignment
      allListings={allListings}
      assignedListingIds={assignedListingIds}
      question={question}
    />
  </>
);
