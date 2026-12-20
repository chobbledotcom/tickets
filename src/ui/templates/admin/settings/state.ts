// effects: pure
/**
 * The state shapes that the settings forms read.
 */

import type { EnabledFeatures } from "#shared/admin-features.ts";
import type { PaymentProviderMode } from "#shared/payment-provider-status.ts";
import type { SettingChoice } from "#shared/settings/values.ts";
import type { SuperuserState } from "#shared/superuser.ts";
import type { PaymentProviderType, Theme } from "#types";

/** The provider whose credentials form the page shows: the one taking new
 *  sales, or the one that owns the payments already taken. It also carries
 *  what the site's stored credentials for it say. */
export type ShownPaymentProvider = {
  /** Whether the credentials this provider needs are stored. */
  readonly configured: boolean;
  /** Which of the provider's estates those credentials point at. */
  readonly mode: PaymentProviderMode;
  readonly provider: PaymentProviderType;
};

/** @unread-fields schema-driven: settingsForm reads state fields through each
 * form definition. */
export type SettingsPageState = {
  paymentProvider: PaymentProviderType | null;
  paymentProviderRecoveryChoices: PaymentProviderType[];
  shownPaymentProvider: ShownPaymentProvider | null;
  /** The site's ISO currency code — decides which providers can be picked. */
  currency: string;
  squareLocationId: string;
  squareSandboxDraft: boolean | null;
  squareWebhookConfigured: boolean;
  webhookUrl: string;
  bookingFee: string;
  taxMode: "none" | "add_to_total" | "calculate_from_total";
  taxRate: string;
  expectedTax: string;
  embedHosts: string;
  enabledFeatures: EnabledFeatures;
  termsAndConditions: string;
  businessEmail: string;
  theme: Theme;
  underlineLinks: boolean;
  headerImageUrl: string;
  storageEnabled: boolean;
  superuser: SuperuserState;
  calendarFeedsEnabled: boolean;
  calendarFeedsGroupBy: SettingChoice<"calendar_feeds_group_by">;
  chobbleCreditInEmails: boolean;
  chobbleCreditOnSite: boolean;
  siteFooter: string;
  warehouseReservedReady: boolean;
};
