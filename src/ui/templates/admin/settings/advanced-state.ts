/**
 * The secondary state shape that the settings forms read.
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
  existingPaymentProvider: PaymentProviderType | null;
  paymentProviderRecoveryNeeded: boolean;
  smsGatewayUsername: string;
  smsGatewayBaseUrl: string;
  smsGatewayPasswordConfigured: boolean;
  smsGatewayPassphraseConfigured: boolean;
  smsGatewayWebhookConfigured: boolean;
};

/** One form section built from the secondary settings page state. */
export type AdvancedSettingsSection = (
  s: AdvancedSettingsPageState,
) => JSX.Element;
