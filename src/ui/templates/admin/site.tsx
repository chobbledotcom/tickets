// effects: pure
/**
 * Admin site page editor templates
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import { dataPageRenderer } from "#templates/admin/admin-page-spec.tsx";
import { SettingsCheckbox } from "#templates/admin/settings/settings-checkbox.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { renderedFieldsSaveForm } from "#templates/components/admin-save-forms.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import {
  SITE_PAGE_FORMS,
  type SitePageName,
  siteHomeForm,
} from "#templates/fields/site.ts";
import type { AdminSession } from "#types";

/** Bind a site editor page to its title key, nav path, and a body built from
 *  the page's two stored values, giving back a `(session, a, b, error?, success?)
 *  => string` page. The site editors differ only in their title/path and
 *  how they render their values — never in this wrapper. */
const siteDataPage = <A, B>(
  titleKey: string,
  route: AdminDestinationId,
  renderBody: (a: A, b: B) => Child,
) => {
  const page = dataPageRenderer(
    route,
    titleKey,
    ([a, b]: readonly [A, B]) => renderBody(a, b),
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
 *  A page whose feature is off draws the box disabled, with no save button. */
export const sitePageTextForm = (
  name: SitePageName,
  value: string,
  disabled = false,
): JSX.Element => {
  const { action, box, field, form } = SITE_PAGE_FORMS[name].text;
  if (disabled) {
    return <Raw html={renderField({ ...box, disabled: true }, value)} />;
  }
  return siteTextForm(box.label)(action, form.render({ [field]: value }));
};

/** One Site editor page's public-page switch. `intro` sits above the box. */
export const sitePageToggle = (
  name: SitePageName,
  enabled: boolean,
  intro?: Child,
): JSX.Element => {
  const { action, field, labelKey } = SITE_PAGE_FORMS[name].toggle;
  return (
    <AdminSaveForm
      action={action}
      legend={t(labelKey)}
      submitLabel={t("common.save")}
    >
      {intro}
      <SettingsCheckbox checked={enabled} label={t(labelKey)} name={field} />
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
  /** Whether the owner has enabled the form */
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

/** What sits above the public contact form switch: the delivery and spam
 * protection notes (always available; Botpoison optional). */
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
      <h2>{t("site.contact.heading")}</h2>

      {sitePageTextForm("contact", contactPageText)}

      {sitePageToggle(
        "contact",
        contactForm.enabled,
        <ContactFormIntro {...contactForm} />,
      )}
    </>
  ),
);

/** State of the optional public order page feature */
interface OrderPageState {
  /** Whether the owner has enabled the order page */
  enabled: boolean;
  /** Number of active, visible listings that appear on the order page */
  listingCount: number;
}

/** Note about how many listings will appear on the order page (or a warning
 * when there are none, since the page would render empty). */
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
