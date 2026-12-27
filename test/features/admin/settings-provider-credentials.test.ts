import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { defineProviderCredentialsRoute } from "#features/admin/settings/provider-credentials.ts";
import { resetI18nForTest } from "#i18n";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import {
  expectFlash,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { mockFn } from "#test-utils/mock-fn.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import {
  adminFormPost,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

type Fields = { merchant: string };

/** The route reads the secret out of the field the registry names for the
 * provider it is built for, so the fake posts under that name too. */
const SECRET_FIELD = PAYMENT_PROVIDERS.stripe.secretField;
type Config = Parameters<typeof defineProviderCredentialsRoute<Fields>>[0];

/** The route reads "a secret is already stored" from the provider's own
 * settings, so a test that needs that state stores a real key. */
const storeProviderSecret = (): Promise<void> =>
  settings.update.stripe.secretKey("sk_test_stored_key");

const makeProviderRoute = (overrides: Partial<Config> = {}) => {
  const saveSecret = mockFn((_value: string, _activateFromMissing: boolean) =>
    Promise.resolve(null),
  );
  const saveFields = mockFn((_fields: Fields) => Promise.resolve());
  const routes = defineProviderCredentialsRoute<Fields>({
    extraFields: (form) => ({ merchant: form.getString("merchant") }),
    logMessage: "Test provider credentials updated",
    provider: "stripe",
    saveFields,
    saveSecret,
    testFn: () => Promise.resolve({ ok: true }),
    validate: () => null,
    ...overrides,
  });
  return { routes, saveFields, saveSecret };
};

const post = async (
  handler: (request: Request) => Promise<Response>,
  fields: Record<string, string>,
): Promise<Response> => {
  await settings.loadKeys([]);
  return handler(
    mockFormRequest(
      "/admin/settings/test-provider",
      {
        csrfToken: await testCsrfToken(),
        settingsVersion: String(settings.version),
        ...fields,
      },
      await testCookie(),
    ),
  );
};

const saveCredentialsWhile = async (
  changeSetting: () => Promise<void>,
): Promise<void> => {
  const saveStarted = Promise.withResolvers<void>();
  const releaseSave = Promise.withResolvers<void>();
  const { routes } = makeProviderRoute({
    saveSecret: async () => {
      saveStarted.resolve();
      await releaseSave.promise;
    },
  });
  const saving = post(routes.save, {
    merchant: "merchant-1",
    [SECRET_FIELD]: "new-secret",
  });
  await saveStarted.promise;
  await changeSetting();
  releaseSave.resolve();
  await saving;
};

describeWithEnv("provider credential route", { db: true }, () => {
  it("saves credentials, selects the provider, and logs the change", async () => {
    const { routes, saveFields, saveSecret } = makeProviderRoute();
    const response = await post(routes.save, {
      merchant: "merchant-1",
      [SECRET_FIELD]: "new-secret",
    });

    expectRedirectWithFlash(
      "/admin/settings/payment?form=settings-stripe#settings-stripe",
      "Stripe key updated and webhook configured successfully",
    )(response);
    expect(saveSecret).toHaveBeenCalledWith("new-secret", true);
    expect(saveFields).toHaveBeenCalledWith({ merchant: "merchant-1" });
    expect(settings.paymentProvider).toBe("stripe");
    expect((await getAllActivityLog()).at(-1)?.message).toBe(
      "Test provider credentials updated",
    );
  });

  it("keeps sales off while updating credentials", async () => {
    await settings.update.setPaymentProviderNone();
    const { routes, saveSecret } = makeProviderRoute();
    await post(routes.save, {
      merchant: "merchant-1",
      [SECRET_FIELD]: "new-secret",
    });

    expect(saveSecret).toHaveBeenCalledWith("new-secret", true);
    expect(settings.paymentProvider).toBeNull();
    expect(settings.paymentProviderSetting).toBe("none");
  });

  it("keeps sales off when they are disabled during a credential save", async () => {
    await settings.update.paymentProvider("square");
    await saveCredentialsWhile(settings.update.setPaymentProviderNone);

    expect(settings.paymentProvider).toBeNull();
    expect(settings.paymentProviderSetting).toBe("none");
  });

  it("keeps a provider selected during a stale credential save", async () => {
    await settings.update.paymentProvider("stripe");
    await saveCredentialsWhile(() => settings.update.paymentProvider("square"));

    expect(settings.paymentProvider).toBe("square");
    expect(settings.lastActivePaymentProvider).toBe("square");
  });

  it("does not save credentials while another settings task runs", async () => {
    await settings.update.currentTask("custom-domain");
    try {
      const { routes, saveFields, saveSecret } = makeProviderRoute();
      const response = await post(routes.save, {
        merchant: "merchant-1",
        [SECRET_FIELD]: "new-secret",
      });

      expectFlash(response, "Another task is already in progress", false);
      expect(saveSecret).not.toHaveBeenCalled();
      expect(saveFields).not.toHaveBeenCalled();
    } finally {
      await settings.update.currentTask("");
    }
  });

  it("keeps sales off when the legacy provider setting is missing", async () => {
    await settings.update.clearPaymentProvider();
    await storeProviderSecret();
    const { routes } = makeProviderRoute();
    await post(routes.save, { merchant: "merchant-1", [SECRET_FIELD]: "" });

    expect(settings.paymentProvider).toBeNull();
    expect(settings.paymentProviderSetting).toBe("none");
  });

  it("allows an empty field when a secret is already stored", async () => {
    await storeProviderSecret();
    const { routes, saveFields, saveSecret } = makeProviderRoute();
    const response = await post(routes.save, {
      merchant: "updated-merchant",
      [SECRET_FIELD]: "",
    });

    expectFlash(
      response,
      "Stripe key updated and webhook configured successfully",
    );
    expect(saveSecret).not.toHaveBeenCalled();
    expect(saveFields).toHaveBeenCalledWith({ merchant: "updated-merchant" });
  });

  it("uses the site words for missing credentials after the routes load", async () => {
    const stripe = () =>
      adminFormPost("/admin/settings/stripe", { stripeSecretKey: "" });
    const before = await stripe();
    expectFlash(before.response, "Stripe secret key is required.", false);
    using _env = withEnv({ I18N_REPLACEMENTS: "required|needed" });
    resetI18nForTest();
    try {
      const after = await stripe();
      expectFlash(after.response, "Stripe secret key is needed.", false);
      const square = await adminFormPost("/admin/settings/square", {
        squareAccessToken: "",
        squareLocationId: "L_test_123",
      });
      expectFlash(square.response, "Square access token is needed.", false);
      const sumup = await adminFormPost("/admin/settings/sumup", {
        sumupApiKey: "",
        sumupMerchantCode: "MC1",
      });
      expectFlash(sumup.response, "SumUp API key is needed.", false);
    } finally {
      resetI18nForTest();
    }
  });

  it("refuses an empty secret when none is stored", async () => {
    const { routes, saveFields } = makeProviderRoute();
    const response = await post(routes.save, {
      merchant: "merchant-1",
      [SECRET_FIELD]: "",
    });

    expectFlash(response, "Stripe secret key is required.", false);
    expect(saveFields).not.toHaveBeenCalled();
  });
});
