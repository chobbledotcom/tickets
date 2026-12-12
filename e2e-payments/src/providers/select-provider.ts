import { catalogWords } from "#e2e/catalog-words.ts";
import type { ProviderName } from "#e2e/config.ts";
import { log } from "#e2e/log.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";

/** The browser controls needed to pick an active payment provider. */
export interface SelectProviderSession {
  check: (name: string, value?: string) => Promise<void>;
  clickButton: (text: string) => Promise<void>;
  goto: (path: string) => Promise<void>;
}

/** Select the active payment provider on the Payment settings page. */
export const selectProvider = async (
  session: SelectProviderSession,
  provider: ProviderName,
): Promise<void> => {
  await session.goto(settingsPagePath("payment"));
  await session.check("paymentProvider", provider);
  await session.clickButton(
    await catalogWords("settings", "settings.save_payment_provider"),
  );
  log(`  selected payment provider: ${provider}`);
};
