import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { adminFormPost } from "#test-utils/session.ts";
import {
  activateStripe,
  describeAdminSettings,
  withSuccessfulStripeWebhook,
} from "#test-utils/settings.ts";

describeAdminSettings(() => {
  it("rejects configuration in demo mode", async () => {
    setDemoModeForTest(true);
    try {
      const { response } = await adminFormPost("/admin/settings/stripe", {
        stripeSecretKey: "sk_test_demo",
      });
      await expectFormError(
        response,
        "Cannot configure Stripe in demo mode",
        403,
      );
    } finally {
      setDemoModeForTest(false);
    }
  });

  it("updates credentials without turning sales back on", async () => {
    await activateStripe("whsec_sales_off");
    await settings.update.setPaymentProviderNone();

    await withSuccessfulStripeWebhook(async () => {
      const { response } = await adminFormPost("/admin/settings/stripe", {
        stripeSecretKey: "sk_test_sales_off",
      });
      expect(response.status).toBe(303);
      expect(settings.paymentProvider).toBeNull();
      expect(settings.lastActivePaymentProvider).toBe("stripe");
      expect(settings.stripe.secretKey).toBe("sk_test_sales_off");
    });
  });
});
