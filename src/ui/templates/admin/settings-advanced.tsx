/**
 * The state shapes that the advanced settings forms read.
 */

import type { AddressLookupSetting } from "#shared/address-lookup/types.ts";
import type { EmailContent } from "#templates/email/shared.ts";
import type { PaymentProviderType, Theme } from "#types";

/** @unread-fields schema-driven: settingsForm reads state fields through each
 * form definition, including the wallet and SMS gateway forms. */
export type AdvancedSettingsPageState = {
  addressLookupProvider: AddressLookupSetting;
  addressLookupApiKeyConfigured: boolean;
  showPublicApi: boolean;
  externalOrderEnabled: boolean;
  emailProvider: string;
  emailApiKeyConfigured: boolean;
  emailFromAddress: string;
  hostEmailLabel: string;
  businessEmail: string;
  confirmationTemplates: EmailContent;
  adminTemplates: EmailContent;
  bunnyCdnEnabled: boolean;
  bunnyDnsEnabled: boolean;
  bunnySubdomain: string;
  bunnyDnsSubdomainSuffix: string;
  subdomainPreview: string;
  subdomainPreviewFullDomain: string;
  customCss: string;
  customDomain: string;
  customDomainLastValidated: string;
  cdnHostname: string;
  appleWalletConfigured: boolean;
  appleWalletPassTypeId: string;
  appleWalletTeamId: string;
  hostAppleWalletLabel: string;
  googleWalletConfigured: boolean;
  googleWalletIssuerId: string;
  googleWalletServiceAccountEmail: string;
  hostGoogleWalletLabel: string;
  theme: Theme;
  listingColumnOrder: string;
  attendeeColumnOrder: string;
  /** The logistics feature decides whether the run-sheet template boxes show,
   * because the run sheet is the only page that renders them. */
  logisticsEnabled: boolean;
  logisticsRunSheetBody: string;
  logisticsRunSheetHeading: string;
  existingPaymentProvider: PaymentProviderType | null;
  paymentProviderRecoveryNeeded: boolean;
  /** How many redirects exist. A stored setting gives it, so the page reads
   *  no table. */
  redirectCount: number;
  smsGatewayUsername: string;
  smsGatewayBaseUrl: string;
  smsGatewayPasswordConfigured: boolean;
  smsGatewayPassphraseConfigured: boolean;
  smsGatewayWebhookConfigured: boolean;
  scheduledTaskKey: string | undefined;
};

/** One form on the advanced settings page, built from the page state. */
export type AdvancedSettingsSection = (
  s: AdvancedSettingsPageState,
) => JSX.Element;
