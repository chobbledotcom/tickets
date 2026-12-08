import { parseEnabledFeatures } from "#shared/admin-features.ts";
import type { SettingsPageState } from "#templates/admin/settings.tsx";

const DEFAULT_ENABLED_FEATURES = parseEnabledFeatures("");

export const defaultSettingsState = (): SettingsPageState => ({
  bookingFee: "0",
  businessEmail: "",
  calendarFeedsEnabled: false,
  calendarFeedsGroupBy: "attendees",
  chobbleCreditInEmails: false,
  chobbleCreditOnSite: false,
  currency: "GBP",
  dashboardType: "listings",
  embedHosts: "",
  enabledFeatures: DEFAULT_ENABLED_FEATURES,
  expectedTax: '{"mode":"none"}',
  headerImageUrl: "",
  paymentProvider: null,
  paymentProviderRecoveryChoices: [],
  publicListingsMode: "default",
  shownPaymentProvider: null,
  siteFooter: "",
  squareWebhookConfigured: false,
  storageEnabled: false,
  superuser: { available: false },
  taxMode: "none",
  taxRate: "",
  termsAndConditions: "",
  theme: "light",
  underlineLinks: false,
  webhookUrl: "https://example.com/payment/webhook",
});
