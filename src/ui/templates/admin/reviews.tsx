/** Admin reviews list, add, edit, and delete pages. The shared record pages
 *  render the shell. This file owns only the review columns and edit form. */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import type { Review } from "#shared/reviews/types.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  type AdminResourcePages,
  catalogParagraph,
  confirmDeleteSpec,
  defineRecordPages,
  deleteLinkColumn,
  writableNameColumn,
} from "#templates/admin/resource-pages.tsx";
import { FormSections } from "#templates/components/aggregate-sections.tsx";
import { ProseIntro } from "#templates/components/prose-intro.tsx";
import {
  renderedFieldsSaveForm,
  SaveForm,
} from "#templates/components/save-form.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { getReviewForm, reviewFormValues } from "#templates/fields/reviews.ts";
import { siteReviewsForm } from "#templates/fields/site.ts";
import type { AdminSession } from "#types";

const reviewColumns = (): TableColumn<Review>[] => [
  writableNameColumn(
    (review) => `/admin/site/reviews/${review.id}/edit`,
    (review) => review.name,
  ),
  translatedTableColumn("rating", "reviews.col.rating", (review) =>
    review.rating === null ? "" : String(review.rating),
  ),
  translatedTableColumn("date", "reviews.col.date", (review) =>
    formatDateLabel(review.date),
  ),
  translatedTableColumn("url", "reviews.col.url", (review) =>
    review.url === null ? (
      ""
    ) : (
      <a href={review.url} rel="nofollow noopener noreferrer" target="_blank">
        {review.url}
      </a>
    ),
  ),
  deleteLinkColumn((review) => `/admin/site/reviews/${review.id}/delete`),
];

const renderFields = (review?: Review) => {
  const form = getReviewForm();
  const values = review ? reviewFormValues(review) : undefined;
  return (
    <FormSections
      sections={[
        {
          children: <Raw html={form.section("details", values)} />,
          legend: t("reviews.section.details"),
        },
      ]}
    />
  );
};

const reviewsIntroForm = renderedFieldsSaveForm(t("common.save"));

/** The reviews list controls: the page switch and the optional intro text. */
export const reviewListIntro = ({
  enabled,
  introText,
}: {
  enabled: boolean;
  introText: string;
}): Child => (
  <>
    <ProseIntro
      heading={t("site.reviews_page_heading")}
      intro={t("reviews.list.intro")}
    />

    <SaveForm
      action="/admin/site/reviews/toggle"
      submitLabel={t("common.save")}
    >
      <label>
        <input
          checked={enabled}
          name="reviewsEnabled"
          type="checkbox"
          value="true"
        />{" "}
        {t("site.reviews_enabled_label")}
      </label>
    </SaveForm>

    {reviewsIntroForm(
      "/admin/site/reviews/intro",
      siteReviewsForm.render({ reviewsIntroText: introText }),
    )}
  </>
);

export const getReviewPages = (listIntro?: Child): AdminResourcePages<Review> =>
  defineRecordPages(reviewRecord, {
    delete: confirmDeleteSpec<Review>({
      label: t("reviews.delete.confirm_label"),
      name: (review) => review.name,
      resource: "reviews",
    }),
    list: {
      add: "reviews.add.submit",
      columns: reviewColumns(),
      empty: catalogParagraph("reviews.list.empty"),
      guide: "settings",
      intro: listIntro ?? catalogParagraph("reviews.list.intro"),
    },
    renderFields,
    resource: "reviews",
  });

/** One review's edit page. */
export const adminReviewEditPage = (
  review: Review,
  session: AdminSession,
  error?: string | undefined,
): string =>
  renderAdminPageSpec({
    active: "/admin/site/reviews",
    body: (
      <SaveForm
        action={`/admin/site/reviews/${review.id}/edit`}
        submitLabel={t("common.save")}
      >
        <h1>{t("reviews.edit.heading")}</h1>
        {renderFields(review)}
      </SaveForm>
    ),
    flash: { error },
    session,
    title: t("reviews.edit.title"),
  });
