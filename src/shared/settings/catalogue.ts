// effects: pure
import { definition } from "#shared/settings/definition.ts";

export type StringStorage = "plaintext" | "encrypted";
export type StringTag = "emailBody";

/** How the settings object reads and writes a string setting.
 *  @unread-fields schema-driven: SETTING_CATALOGUE satisfies SettingConfig, so
 *  the compiler types each entry's accessor from this shape. */
export type AccessorConfig = {
  name: string;
  readOnly?: true;
};

type StringSettingConfig = {
  kind: "string";
  key: Lowercase<string>;
  storage: StringStorage;
  tags?: readonly StringTag[];
  accessor?: AccessorConfig;
};

/** The generated accessors that a switch or a choice leaves out. Without it,
 *  the setting gets a getter and a writer, both named from its key. */
type ValueAccess = "readOnly" | "none";

type BoolSettingConfig = {
  kind: "bool";
  key: Lowercase<string>;
  default: boolean;
  access?: ValueAccess;
};

type ChoiceSettingConfig = {
  kind: "choice";
  key: Lowercase<string>;
  options: readonly [string, ...string[]];
  default: string;
  access?: ValueAccess;
};

type JsonSettingConfig = {
  kind: "json";
  key: Lowercase<string>;
  storage: StringStorage;
};

type SettingConfig =
  | StringSettingConfig
  | JsonSettingConfig
  | BoolSettingConfig
  | ChoiceSettingConfig
  | { key: Lowercase<string>; kind: "snapshot" | "control" };

/** A string setting that no generated accessor reads. */
const stringSetting =
  <const Storage extends StringStorage>(storage: Storage) =>
  <const Key extends string>(key: Key) =>
    definition({ key, kind: "string", storage });

const stringSettingEncrypted = stringSetting("encrypted");
const stringSettingPlaintext = stringSetting("plaintext");

/** A JSON-encoded setting decoded on read and memoized by stored text. */
const jsonSetting = <
  const Storage extends StringStorage,
  const Key extends string,
>(
  storage: Storage,
  key: Key,
) => definition({ key, kind: "json", storage });

/** Refresh the email body when a template or credential changes. */
const emailBodySetting = <const Key extends string>(key: Key) =>
  definition({ ...stringSettingEncrypted(key), tags: ["emailBody"] });

/** A setting that the settings object reads and writes by a name. */
const accessorSetting = <
  const Storage extends StringStorage,
  const Name extends string,
  const Key extends string,
>(
  storage: Storage,
  name: Name,
  key: Key,
) => definition({ accessor: { name }, key, kind: "string", storage });

/** A plaintext setting that the settings object reads by a name and never
 * writes. Another module stores it. */
const readOnlySetting = <const Name extends string, const Key extends string>(
  name: Name,
  key: Key,
) =>
  definition({
    accessor: { name, readOnly: true as const },
    ...stringSettingPlaintext(key),
  });

/** An on/off setting. The row holds "true" or "false". */
const boolSetting = <const Key extends string>(key: Key, fallback: boolean) =>
  definition({ default: fallback, key, kind: "bool" });

/** A switch stored by a separate writer. */
const readOnlySwitch = <const Key extends string>(key: Key) =>
  definition({ access: "readOnly", default: false, key, kind: "bool" });

/** A setting that holds one value from a fixed list. The settings form shows
 *  the values in the list order. */
const choiceSetting = <
  const Key extends string,
  const Options extends readonly [string, ...string[]],
>(
  key: Key,
  options: Options,
  fallback: Options[number],
) => definition({ default: fallback, key, kind: "choice", options });

/* jscpd:ignore-start -- static settings registry data, not code */
export const SETTING_CATALOGUE = [
  boolSetting("auto_purge_orphans", true),
  boolSetting("calendar_feeds_enabled", false),
  readOnlySwitch("chobble_credit_in_emails"),
  readOnlySwitch("chobble_credit_on_site"),
  boolSetting("contact_form_enabled", false),
  // Derived when the stylesheet is saved, so the CSP builder reads a flag
  // instead of scanning the stylesheet on every response. The custom CSS
  // writer stores it.
  readOnlySwitch("custom_css_bunny_fonts"),
  boolSetting("external_order_enabled", false),
  boolSetting("order_enabled", false),
  // The reviews switch drives the public nav on every public page.
  boolSetting("reviews_enabled", false),
  boolSetting("show_public_api", false),
  // The Square settings read and write it beside the other Square settings.
  definition({
    access: "none",
    default: false,
    key: "square_sandbox",
    kind: "bool",
  }),
  boolSetting("underline_links", false),
  boolSetting("warehouse_reserved_ready", false),
  // A site that never stored the flag never shows the welcome message.
  boolSetting("welcome_enabled", false),
  choiceSetting(
    "calendar_feeds_group_by",
    ["attendees", "listings"],
    "attendees",
  ),
  choiceSetting("listing_mode", ["text", "image"], "text"),
  choiceSetting(
    "public_listings_mode",
    ["default", "submenu", "categories", "hidden"],
    "default",
  ),
  // Read and written under settings.addressLookup.provider.
  definition({
    access: "none",
    default: "none",
    key: "address_lookup_provider",
    kind: "choice",
    options: ["none", "easypostcodes"],
  }),
  choiceSetting("superuser_choice", ["", "self-managed", "enabled"], ""),
  choiceSetting("theme", ["light", "dark"], "light"),
  accessorSetting("plaintext", "terms", "terms_and_conditions"),
  accessorSetting("plaintext", "bulkEmailDraft", "bulk_email_draft"),
  stringSettingPlaintext("email_provider"),
  stringSettingEncrypted("address_lookup_api_key"),
  jsonSetting("plaintext", "enabled_features"),
  jsonSetting("plaintext", "tax"),
  // Custom CSS is served verbatim as a public stylesheet at /custom.css, so it
  // is stored unencrypted. There is nothing secret about it.
  accessorSetting("plaintext", "customCss", "custom_css"),
  accessorSetting("plaintext", "customDomain", "custom_domain"),
  readOnlySetting("customDomainLastValidated", "custom_domain_last_validated"),
  accessorSetting("plaintext", "bunnySubdomain", "bunny_subdomain"),
  accessorSetting("plaintext", "currentTask", "current_task"),
  readOnlySetting("publicKey", "public_key"),
  // How many redirects the redirects table holds. Every redirect write sets it
  // in the same batch as the row. The advanced settings page and the
  // missing-page check read it from the settings that load for every request.
  // They do not query the table.
  readOnlySetting("redirectCount", "redirect_count"),
  readOnlySetting("wrappedPrivateKey", "wrapped_private_key"),
  stringSettingPlaintext("square_location_id"),
  stringSettingPlaintext("stripe_webhook_endpoint_id"),
  stringSettingPlaintext("sumup_merchant_code"),
  // The provider that was active before the operator switched new sales off
  // ("none"). Its credentials stay stored. Refunds, replayed callbacks, and
  // in-flight completions of payments that already exist keep running against
  // the provider that captured them. The money does not get stranded.
  stringSettingPlaintext("last_active_payment_provider"),
  readOnlySetting("supportFormLastSubmitted", "support_form_last_submitted"),
  accessorSetting("plaintext", "listingColumnOrder", "listing_column_order"),
  accessorSetting("plaintext", "attendeeColumnOrder", "attendee_column_order"),
  // The run sheet's two Liquid templates. The text is the owner's own markup
  // for a signed-in admin page, so it is stored unencrypted.
  accessorSetting(
    "plaintext",
    "logisticsRunSheetBody",
    "logistics_run_sheet_body",
  ),
  accessorSetting(
    "plaintext",
    "logisticsRunSheetHeading",
    "logistics_run_sheet_heading",
  ),
  // The invoice text the operator kept on the last invoice they made. It holds
  // no customer facts, so it is stored unencrypted.
  accessorSetting("plaintext", "invoiceBodyTemplate", "invoice_body_template"),
  accessorSetting("plaintext", "smsGatewayBaseUrl", "sms_gateway_base_url"),
  accessorSetting("encrypted", "businessEmail", "business_email"),
  accessorSetting("encrypted", "headerImageUrl", "header_image_url"),
  accessorSetting("encrypted", "websiteTitle", "website_title"),
  accessorSetting("encrypted", "homepageText", "homepage_text"),
  accessorSetting("encrypted", "contactPageText", "contact_page_text"),
  accessorSetting("encrypted", "listingsIntroText", "listings_intro_text"),
  accessorSetting("encrypted", "newsIntroText", "news_intro_text"),
  accessorSetting("encrypted", "orderIntroText", "order_intro_text"),
  accessorSetting("encrypted", "reviewsIntroText", "reviews_intro_text"),
  accessorSetting("encrypted", "siteFooter", "site_footer"),
  stringSettingEncrypted("stripe_secret_key"),
  stringSettingEncrypted("stripe_webhook_secret"),
  stringSettingEncrypted("square_access_token"),
  stringSettingEncrypted("square_webhook_signature_key"),
  stringSettingEncrypted("sumup_api_key"),
  accessorSetting("encrypted", "embedHosts", "embed_hosts"),
  emailBodySetting("email_api_key"),
  emailBodySetting("email_from_address"),
  emailBodySetting("email_tpl_confirmation_subject"),
  emailBodySetting("email_tpl_confirmation_html"),
  emailBodySetting("email_tpl_confirmation_text"),
  emailBodySetting("email_tpl_admin_subject"),
  emailBodySetting("email_tpl_admin_html"),
  emailBodySetting("email_tpl_admin_text"),
  stringSettingEncrypted("apple_wallet_pass_type_id"),
  stringSettingEncrypted("apple_wallet_team_id"),
  stringSettingEncrypted("apple_wallet_signing_cert"),
  stringSettingEncrypted("apple_wallet_signing_key"),
  stringSettingEncrypted("apple_wallet_wwdr_cert"),
  stringSettingEncrypted("google_wallet_issuer_id"),
  stringSettingEncrypted("google_wallet_service_account_email"),
  stringSettingEncrypted("google_wallet_service_account_key"),
  accessorSetting(
    "encrypted",
    "smsGatewayPassphrase",
    "sms_gateway_passphrase",
  ),
  accessorSetting("encrypted", "smsGatewayUsername", "sms_gateway_username"),
  accessorSetting("encrypted", "smsGatewayPassword", "sms_gateway_password"),
  accessorSetting(
    "encrypted",
    "smsGatewayWebhookSecret",
    "sms_gateway_webhook_secret",
  ),
  // The defaults blob can carry a webhook / thank-you URL, which commonly hold
  // bearer tokens or private endpoints. The same fields are encrypted on
  // listings, so the shared default is encrypted at rest too.
  jsonSetting("encrypted", "listing_defaults"),
  { key: "country", kind: "snapshot" },
  { key: "orphan_purge_retention", kind: "snapshot" },
  { key: "payment_provider", kind: "snapshot" },
  { key: "booking_fee", kind: "snapshot" },
  { key: "settings_version", kind: "control" },
  { key: "setup_complete", kind: "control" },
] as const satisfies readonly SettingConfig[];
/* jscpd:ignore-end */

export type CatalogueEntry = (typeof SETTING_CATALOGUE)[number];
