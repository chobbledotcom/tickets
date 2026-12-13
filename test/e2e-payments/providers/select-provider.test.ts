/** Regression tests for selecting a payment provider through the admin UI. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  type SelectProviderSession,
  selectProvider,
} from "#e2e/providers/select-provider.ts";
import { lazyRef } from "#fp";
import {
  PAYMENT_PROVIDER_IDS,
  PAYMENT_PROVIDERS,
} from "#shared/payment-providers.ts";
import { settingsPagePath } from "#shared/settings/pages.ts";
import { hasCheckedInput } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { loggedInAdminBrowser } from "#test-utils/e2e.ts";
import { usableInputsOfKind } from "#test-utils/test-browser/forms.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** Drive TestBrowser through the controls selectProvider uses. */
const browserSession = (browser: TestBrowser): SelectProviderSession => {
  const [checked, setChecked] = lazyRef<Record<string, string>>(() => ({}));
  return {
    check: (name, value) => {
      const selected = String(value);
      const radios = usableInputsOfKind(browser.page, "radio").map(
        (el) => `${el.getAttribute("name")}=${el.getAttribute("value")}`,
      );
      expect(radios).toContain(`${name}=${selected}`);
      setChecked({ [name]: selected });
      return Promise.resolve();
    },
    clickButton: (text) => browser.submitForm(checked(), text),
    goto: async (path) => {
      expect(await browser.visit(path)).toBe(200);
    },
  };
};

describeWithEnv("selectProvider", { db: true }, () => {
  for (const provider of PAYMENT_PROVIDER_IDS) {
    it(`opens the Payment settings page and saves ${provider}`, async () => {
      using _logs = stub(console, "log");
      const browser = await loggedInAdminBrowser();

      await selectProvider(browserSession(browser), provider);

      expect(browser.currentUrl).toBe(settingsPagePath("payment"));
      expect(
        hasCheckedInput(browser.currentHtml, "paymentProvider", provider),
      ).toBe(true);
      expect(browser.currentHtml).toContain(`id="settings-${provider}"`);
      expect(browser.currentHtml).toContain(
        `name="${PAYMENT_PROVIDERS[provider].secretField}"`,
      );
    });
  }
});
