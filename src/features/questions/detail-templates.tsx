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
import { adminDestinationAllowed } from "#shared/admin-surface/index.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists/lists.ts";
import { errorFlash } from "#templates/admin/admin-page.tsx";
import { answerLevelLabel } from "#templates/admin/answer-level.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { CheckboxLabel } from "#templates/components/aggregate-sections.tsx";
import {
  LinkedItemsCheckboxes,
  toLinkedItemOptions,
} from "#templates/components/linked-items.tsx";
import { orderedChildSection } from "#templates/components/reorder-list.tsx";
import { SelectField } from "#templates/components/select-field.tsx";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";
import { answerTextForm, getQuestionTextForm } from "./forms.ts";

/** Which listings a question applies to: the assign-to-listings form (or, in
 * read-only mode, the plain text of the assigned names). */
const QuestionListingAssignment = ({
  allListings,
  assignedListingIds,
  question,
  surface,
}: {
  allListings: ListingOption[];
  assignedListingIds: Set<number>;
  question: QuestionWithAnswers;
  surface: SurfaceViewer;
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
  if (
    !adminDestinationAllowed(
      "questionListings",
      surface.adminLevel,
      surface.mode,
      "POST",
    )
  ) {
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

/** A change to or from free text can orphan stored answers. */
const questionEditFields = (
  question: QuestionWithAnswers,
  values: SubmittedValueProps["values"],
): JSX.Element => {
  const form = getQuestionTextForm();
  const [, display] = form.fields;
  return (
    <>
      <Raw html={form.renderField("text", values?.text ?? question.text)} />
      <input name="answerLevel" type="hidden" value={question.answerLevel} />
      {question.displayType === "free_text" ? (
        <input name={display.name} type="hidden" value={question.displayType} />
      ) : (
        <label>
          {display.label}
          <SelectField
            name={display.name}
            options={display.options.filter(
              ({ value }) => value !== "free_text",
            )}
            value={values?.displayType ?? question.displayType}
          />
        </label>
      )}
    </>
  );
};

export const QuestionEditPanel = ({
  question,
  error,
  values,
}: {
  question: QuestionWithAnswers;
} & SubmittedValueProps): JSX.Element => (
  <>
    {errorFlash(error)}
    <AdminSaveForm
      action={`/admin/questions/${question.id}/edit`}
      hideWhenBlocked
      legend={t("terms.question")}
      submitLabel={t("questions.edit.update")}
    >
      {questionEditFields(question, values)}
    </AdminSaveForm>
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
  surface,
}: {
  question: QuestionWithAnswers;
  allListings: ListingOption[];
  assignedListingIds: Set<number>;
  surface: SurfaceViewer;
}): JSX.Element => (
  <>
    <h2>{t("questions.assign_to_listings")}</h2>
    <QuestionListingAssignment
      allListings={allListings}
      assignedListingIds={assignedListingIds}
      question={question}
      surface={surface}
    />
  </>
);
