// effects: pure
/**
 * Admin site page editor templates
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { dataPageRenderer } from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { renderedFieldsSaveForm } from "#templates/components/admin-save-forms.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import {
  SITE_PAGE_FORMS,
  type SitePageName,
  type SiteTogglePageName,
  siteHomeForm,
} from "#templates/fields/site.ts";
import type { AdminSession } from "#types";

export const siteDataPage = <A, B>(
  titleKey: string,
  route: AdminDestinationId,
  renderBody: (a: A, b: B) => Child,
  headingKey?: string,
) => {
  const page = dataPageRenderer(
    route,
    titleKey,
    ([a, b]: readonly [A, B]) => (
      <>
        {headingKey !== undefined && <h2>{t(headingKey)}</h2>}
        {renderBody(a, b)}
      </>
    ),
    true,
  );
  return (
    session: AdminSession,
    a: A,
    b: B,
    error?: string,
    success?: string,
  ): string => page(session, [a, b], error, success);
};

const siteTextForm = (legend: string) =>
  renderedFieldsSaveForm(t("common.save"), legend);

/** One Site editor page's Markdown text box form, filled with the saved text.
 *  A disabled page or a read-only site draws the box disabled, with no save
 *  button. */
export const sitePageTextForm = (
  name: SitePageName,
  value: string,
  disabled = false,
): JSX.Element => {
  const { action, box, field, form } = SITE_PAGE_FORMS[name].text;
  if (disabled || isReadOnly()) {
    return <Raw html={renderField({ ...box, disabled: true }, value)} />;
  }
  return siteTextForm(box.label)(action, form.render({ [field]: value }));
};

/** One Site editor page's public-page switch. `intro` sits above the box. */
export const sitePageToggle = (
  name: SiteTogglePageName,
  enabled: boolean,
  intro?: Child,
): Child => {
  if (isReadOnly()) return null;
  const { action, field, labelKey } = SITE_PAGE_FORMS[name].toggle;
  return (
    <AdminSaveForm
      action={action}
      legend={t(labelKey)}
      submitLabel={t("common.save")}
    >
      {intro}
      <Raw
        html={renderField(
          { label: t(labelKey), name: field, type: "checkbox" },
          enabled ? "true" : undefined,
        )}
      />
    </AdminSaveForm>
  );
};

/**
 * Homepage editor - website title + homepage text.
 */
export const adminSiteHomePage = siteDataPage<string, string>(
  "site.home_title",
  "site",
  (websiteTitle, homepageText) =>
    siteTextForm(t("site.home.heading"))(
      "/admin/site",
      siteHomeForm.render({
        homepageText,
        websiteTitle,
      }),
    ),
);

/** State of the optional public contact form feature */
interface ContactFormState {
  /** Whether Botpoison spam protection is configured (env keys set) */
  botpoisonEnabled: boolean;
  enabled: boolean;
  /** Whether a business email is set (required for delivery) */
  hasBusinessEmail: boolean;
}

/** Spam-protection status note: Botpoison is an optional enhancement. */
const SpamProtectionNote = ({
  botpoisonEnabled,
}: {
  botpoisonEnabled: boolean;
}): JSX.Element =>
  botpoisonEnabled ? (
    <p>
      <small>{t("site.contact.spam_active")}</small>
    </p>
  ) : (
    <p>
      <small>
        <Raw html={t("site.contact.spam_inactive_html")} />
      </small>
    </p>
  );

const ContactFormIntro = ({
  hasBusinessEmail,
  botpoisonEnabled,
}: ContactFormState): JSX.Element => (
  <>
    <div class="prose">
      <h2>{t("site.contact_form_heading")}</h2>
      <p>{t("site.contact.form_intro")}</p>
      {!hasBusinessEmail && (
        <ErrorNote>{t("site.contact.business_email_required")}</ErrorNote>
      )}
    </div>
    <SpamProtectionNote botpoisonEnabled={botpoisonEnabled} />
  </>
);

/**
 * Contact page editor
 */
export const adminSiteContactPage = siteDataPage<string, ContactFormState>(
  "site.contact_title",
  "siteContact",
  (contactPageText, contactForm) => (
    <>
      {sitePageTextForm("contact", contactPageText)}

      {sitePageToggle(
        "contact",
        contactForm.enabled,
        <ContactFormIntro {...contactForm} />,
      )}
    </>
  ),
  "site.contact.heading",
);

/** State of the optional public order page feature */
interface OrderPageState {
  enabled: boolean;
  /** Number of active, visible listings that appear on the order page */
  listingCount: number;
}

const OrderListingsNote = ({
  listingCount,
}: {
  listingCount: number;
}): JSX.Element =>
  listingCount === 0 ? (
    <ErrorNote>
      <Raw html={t("site.order.no_listings_html")} />
    </ErrorNote>
  ) : (
    <p>
      <small>{t("site.order.listings_count", { count: listingCount })}</small>
    </p>
  );

/**
 * Order page editor — toggle the public `/order` gallery on/off and edit the
 * intro text shown above the item grid.
 */
export const adminSiteOrderPage = siteDataPage<string, OrderPageState>(
  "site.order_title",
  "siteOrder",
  (introText, state) => (
    <>
      <div class="prose">
        <h2>{t("site.order_page_heading")}</h2>
        <p>
          <Raw html={t("site.order.page_intro_html")} />
        </p>
        <OrderListingsNote listingCount={state.listingCount} />
      </div>

      {sitePageToggle("order", state.enabled)}

      {sitePageTextForm("order", introText, !state.enabled)}
    </>
  ),
);
