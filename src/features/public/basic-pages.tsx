// effects: pure
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { CONTACT_JS_PATH } from "#shared/asset-paths.ts";
import { getContactForm } from "#shared/forms/contact.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { MessageFields } from "#shared/forms/message-fields.tsx";
import { savedFormValue } from "#shared/forms/saved-data.ts";
import { renderPageMarkdown } from "#shared/markdown/index.ts";
import {
  feedDiscoveryTags,
  MarkdownProse,
  type PublicNavProps,
  publicPage,
  titleWithSiteName,
} from "#templates/public/shared.tsx";

export type PublicPageType = "home" | "terms";

/**
 * Public site page - basic page with nav and content
 */
export const publicSitePage = (
  pageType: PublicPageType,
  nav: PublicNavProps,
  content: string | null,
): string => {
  const home = pageType === "home";
  const websiteTitle = settingsRead.websiteTitle;
  const pageTitle =
    home && websiteTitle
      ? websiteTitle
      : titleWithSiteName(
          home ? t("public.home") : t("public.terms_and_conditions"),
        );

  return publicPage(
    pageTitle,
    nav,
    home,
  )(
    <div class="prose">
      {content ? (
        <Raw html={renderPageMarkdown(content)} />
      ) : (
        <p>
          <em>{t("public.no_content")}</em>
        </p>
      )}
    </div>,
  );
};

/** Message form shown on the public contact page. */
const ContactForm = ({
  botpoisonPublicKey,
}: {
  botpoisonPublicKey: string;
}): JSX.Element => {
  const form = getContactForm();
  const botpoisonAttr: Record<`data-${string}`, string> = botpoisonPublicKey
    ? { "data-botpoison-public-key": botpoisonPublicKey }
    : {};
  return (
    <CsrfForm action="/contact" {...botpoisonAttr}>
      <h2>{t("public.send_us_a_message")}</h2>
      <Raw html={form.renderField("email", savedFormValue("email"))} />
      <MessageFields form={form} />
    </CsrfForm>
  );
};

/**
 * Public contact page - optional descriptive text plus, when the contact form
 * is active, a message form. The Botpoison widget script is loaded only when a
 * public key is configured (progressive enhancement).
 */
export const contactPage = (options: {
  content?: string | null;
  formActive: boolean;
  botpoisonPublicKey: string;
  nav: PublicNavProps;
}): string => {
  const { content, formActive, botpoisonPublicKey } = options;
  const pageTitle = titleWithSiteName(t("public.contact"));
  const loadWidget = formActive && botpoisonPublicKey !== "";
  const feedTags = feedDiscoveryTags(options.nav.hasNews);
  const headExtra = loadWidget
    ? `${feedTags}\n<script defer src="${CONTACT_JS_PATH}"></script>`
    : feedTags;

  return publicPage(
    pageTitle,
    options.nav,
    false,
    headExtra,
  )(
    <>
      <MarkdownProse markdown={content} />
      {formActive && <ContactForm botpoisonPublicKey={botpoisonPublicKey} />}
    </>,
  );
};
