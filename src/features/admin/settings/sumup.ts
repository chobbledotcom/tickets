/**
 * Admin SumUp settings routes - credential configuration and connection test
 * Owner-only access enforced via defineProviderCredentialsRoute
 */

import { settings } from "#db/settings.ts";
import {
  connectionTest,
  sumupConnectionAnswer,
} from "#features/admin/settings/connection-lines.ts";
import { defineProviderCredentialsRoute } from "#features/admin/settings/provider-credentials.ts";
import { t } from "#i18n";
import { providerCurrencyBlock } from "#shared/payment-providers.ts";
import { sumupApi } from "#shared/sumup.ts";

type SumupFields = {
  merchantCode: string;
};

export const sumupRoutes = defineProviderCredentialsRoute<SumupFields>({
  extraFields: (form) => ({
    merchantCode: form.getString("sumupMerchantCode"),
  }),
  logMessage: "SumUp credentials updated",
  provider: "sumup",
  saveFields: ({ merchantCode }) =>
    settings.update.sumup.merchantCode(merchantCode),
  saveSecret: settings.update.sumup.apiKey,
  testFn: connectionTest(
    () => sumupApi.testSumupConnection(),
    sumupConnectionAnswer,
  ),
  validate: ({ merchantCode }) => {
    const currencyBlock = providerCurrencyBlock("sumup", settings.currency);
    if (currencyBlock) return currencyBlock;
    if (!merchantCode) return t("error.sumup_merchant_required");
    return null;
  },
});
