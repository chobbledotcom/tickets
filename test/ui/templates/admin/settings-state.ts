import { parseEnabledFeatures } from "#shared/admin-features.ts";
import type { SettingsPageState } from "#templates/admin/settings/state.ts";

const DEFAULT_ENABLED_FEATURES = parseEnabledFeatures("");

export const defaultSettingsState = (): SettingsPageState => ({
  bookingFee: "0",
  businessEmail: "",
  calendarFeedsEnabled: false,
  calendarFeedsGroupBy: "attendees",
  chobbleCreditInEmails: false,
  chobbleCreditOnSite: false,
  currency: "GBP",
  embedHosts: "",
  enabledFeatures: DEFAULT_ENABLED_FEATURES,
  expectedTax: '{"mode":"none"}',
  headerImageUrl: "",
  paymentProvider: null,
  paymentProviderRecoveryChoices: [],
  shownPaymentProvider: null,
  siteFooter: "",
  squareLocationId: "",
  squareSandboxDraft: null,
  squareWebhookConfigured: false,
  storageEnabled: false,
  superuser: { available: false },
  taxMode: "none",
  taxRate: "",
  termsAndConditions: "",
  theme: "light",
  underlineLinks: false,
  warehouseReservedReady: false,
  webhookUrl: "https://example.com/payment/webhook",
});
