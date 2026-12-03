/** Admin reviews list, add, edit, and delete pages. The shared record pages
 *  render the shell. This file owns only the review columns and edit form. */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import type { Review } from "#shared/reviews/types.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  type AdminResourcePages,
  catalogParagraph,
  defineRecordPages,
  deleteLinkColumn,
  writableNameColumn,
} from "#templates/admin/resource-pages.tsx";
import { sitePageTextForm, sitePageToggle } from "#templates/admin/site.tsx";
import { FormSections } from "#templates/components/aggregate-sections.tsx";
import {
  ItemLinkCheckboxes,
  type ItemLinks,
} from "#templates/components/item-link-checkboxes.tsx";
import { ProseIntro } from "#templates/components/prose-intro.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { getReviewForm } from "#templates/fields/reviews.ts";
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

const renderFields = (links: ItemLinks, review?: Review) => {
  const form = getReviewForm();
  return (
    <>
      <FormSections
        sections={[
          {
            children: <Raw html={form.render(review)} />,
            legend: t("reviews.section.details"),
          },
        ]}
      />
      <ItemLinkCheckboxes
        empty={t("linked_items.empty")}
        grid={{
          heading: t("reviews.linked_items.heading"),
          more: (type) =>
            t("reviews.linked_items.more", { type: type.toLowerCase() }),
          note: (count) => t("reviews.linked_items.count", { count }),
        }}
        links={links}
        name="reviewItems"
      />
    </>
  );
};

/** The reviews list controls: the public-page switch and the optional intro
 *  text. The switch stays available while the reviews page is off. */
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

    {sitePageTextForm("reviews", introText, !enabled)}

    {sitePageToggle("reviews", enabled, <p>{t("site.reviews_toggle_hint")}</p>)}
  </>
);

export const getReviewPages = (
  listIntro: Child,
): Pick<AdminResourcePages<Review>, "listPage"> =>
  defineRecordPages(reviewRecord, {
    list: {
      add: "reviews.add.submit",
      columns: reviewColumns(),
      empty: catalogParagraph("reviews.list.empty"),
      guide: true,
      intro: listIntro,
    },
  });

export const reviewDeletePage = recordDeletePage<Review>("reviewDelete", {
  name: recordName,
});

/** The shared shell around a review form page. */
const reviewPage = (
  session: AdminSession,
  title: string,
  body: Child,
  error?: string | undefined,
): string =>
  renderAdminPageSpec({
    body,
    flash: { error },
    route: "siteReviews",
    session,
    title,
  });

/** One review form page, with its own action and field heading. */
const reviewFormPage = (
  session: AdminSession,
  links: ItemLinks,
  config: {
    action: string;
    heading: string;
    submitIcon?: "plus" | undefined;
    submitLabel: string;
    title: string;
    review?: Review | undefined;
  },
  error?: string | undefined,
): string =>
  reviewPage(
    session,
    config.title,
    <SaveForm
      action={config.action}
      submitLabel={config.submitLabel}
      {...(config.submitIcon === undefined
        ? {}
        : { submitIcon: config.submitIcon })}
    >
      <h1>{config.heading}</h1>
      {renderFields(links, config.review)}
    </SaveForm>,
    error,
  );

/** The action, headings, and submit words of one review form page. */
const reviewPageConfig = (review?: Review) => ({
  action: review
    ? `/admin/site/reviews/${review.id}/edit`
    : "/admin/site/reviews",
  heading: review ? t("reviews.edit.heading") : t("reviews.add.heading"),
  review,
  submitIcon: review === undefined ? ("plus" as const) : undefined,
  submitLabel: review ? t("common.save") : t("reviews.add.submit"),
  title: review ? t("reviews.edit.title") : t("reviews.add.title"),
});

/** The page that starts a new review, with the records it can link to. */
export const adminReviewNewPage = (
  session: AdminSession,
  links: ItemLinks,
  error?: string | undefined,
): string => {
  const config = reviewPageConfig();
  return reviewFormPage(session, links, config, error);
};

/** One review's edit page. */
export const adminReviewEditPage = (
  review: Review,
  links: ItemLinks,
  session: AdminSession,
  error?: string | undefined,
): string => reviewFormPage(session, links, reviewPageConfig(review), error);
