import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import type { PaymentProviderMode } from "#shared/payment-provider-status.ts";
import {
  PAYMENT_PROVIDER_IDS,
  PAYMENT_PROVIDERS,
} from "#shared/payment-providers.ts";
import {
  PaymentProviderForm,
  ProviderCredentialsForm,
  SquareWebhookForm,
} from "#templates/admin/settings/payment.tsx";
import type { SettingsPageState } from "#templates/admin/settings/state.ts";
import { defaultSettingsState } from "#test/ui/templates/admin/settings-state.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { hasCheckedInput, inputTagWithValue } from "#test-utils/csrf.ts";
import type { PaymentProviderType } from "#types";

/** Render one payment form over the default state plus the given overrides. */
const render = (
  form: (s: SettingsPageState) => JSX.Element | null,
  overrides: Partial<SettingsPageState> = {},
): string => String(form({ ...defaultSettingsState(), ...overrides }) ?? "");

/** The page state that shows one provider's credentials form. */
const showing = (
  provider: PaymentProviderType,
  values: { configured?: boolean; mode?: PaymentProviderMode } = {},
): Partial<SettingsPageState> => ({
  shownPaymentProvider: {
    configured: values.configured ?? false,
    mode: values.mode ?? "unknown",
    provider,
  },
});

/** One provider's credentials form as HTML. */
const credentials = (
  provider: PaymentProviderType,
  values: { configured?: boolean; mode?: PaymentProviderMode } = {},
): string => render(ProviderCredentialsForm, showing(provider, values));

describe("settings payment forms", () => {
  beforeAll(setupAdminPageTest);

  describe("PaymentProviderForm", () => {
    it("posts the provider choice to its own settings route", () => {
      const html = render(PaymentProviderForm);
      expectIncludesAll(html, [
        'action="/admin/settings/payment-provider"',
        'id="settings-payment-provider"',
        '<div class="prose">',
        "<legend>Payment Provider</legend>",
      ]);
    });

    it("attaches each registry label to its own radio value", () => {
      const html = render(PaymentProviderForm);
      for (const id of PAYMENT_PROVIDER_IDS) {
        assertStringIncludes(
          html,
          `${inputTagWithValue(html, id)}${PAYMENT_PROVIDERS[id].label}`,
        );
      }
    });

    it("checks exactly the radio matching the saved provider", () => {
      const values: Array<"none" | (typeof PAYMENT_PROVIDER_IDS)[number]> = [
        "none",
        ...PAYMENT_PROVIDER_IDS,
      ];
      for (const selected of values) {
        const html = render(PaymentProviderForm, {
          paymentProvider: selected === "none" ? null : selected,
        });
        for (const value of values) {
          expect(hasCheckedInput(html, "paymentProvider", value)).toBe(
            value === selected,
          );
        }
      }
    });

    it("offers every provider when the site currency suits them all", () => {
      const html = render(PaymentProviderForm, { currency: "GBP" });
      for (const id of PAYMENT_PROVIDER_IDS) {
        assert(!inputTagWithValue(html, id).includes("disabled"));
      }
      assert(!html.includes('<small class="notice">'));
    });

    it("switches off a provider that cannot take the site currency", () => {
      const html = render(PaymentProviderForm, { currency: "JPY" });
      assertStringIncludes(inputTagWithValue(html, "sumup"), "disabled");
      assert(!inputTagWithValue(html, "stripe").includes("disabled"));
      assert(!inputTagWithValue(html, "square").includes("disabled"));
      assertStringIncludes(
        html,
        '<small class="notice">SumUp cannot take payments in JPY. ' +
          "Choose a different payment provider.</small>",
      );
    });
  });

  describe("ProviderCredentialsForm", () => {
    it("renders nothing until a provider is chosen or remembered", () => {
      expect(render(ProviderCredentialsForm)).toBe("");
    });

    for (const provider of PAYMENT_PROVIDER_IDS) {
      const { label, secretField } = PAYMENT_PROVIDERS[provider];

      it(`posts ${label} credentials to that provider's own route`, () => {
        const html = credentials(provider);
        expectIncludesAll(html, [
          `action="/admin/settings/${provider}"`,
          `id="settings-${provider}"`,
          `name="${secretField}"`,
        ]);
      });

      it(`opens ${label} with the not-configured hint and the guide link`, () => {
        const html = credentials(provider);
        expectIncludesAll(html, [
          '<div class="prose">',
          `<legend>${label} settings</legend>`,
          `No ${label} credentials are saved`,
          'href="/admin/guide#payment-setup"',
          "Read the payment setup guide",
        ]);
      });

      it(`swaps in the configured hint and masks the stored ${label} secret`, () => {
        const html = credentials(provider, { configured: true });
        assertStringIncludes(html, `Your ${label} credentials are saved`);
        const field = html.match(
          new RegExp(`<input[^>]*name="${secretField}"[^>]*>`),
        )?.[0];
        assertStringIncludes(field ?? "", `value="${MASK_SENTINEL}"`);
      });

      it(`leaves the ${label} secret field empty when none is stored`, () => {
        assert(!credentials(provider).includes(MASK_SENTINEL));
      });

      it(`offers ${label} a connection test only once it is configured`, () => {
        const configured = credentials(provider, { configured: true });
        expectIncludesAll(configured, [
          `<button class="secondary" data-testing="Testing..." id="${provider}-test-btn"`,
          "Test connection",
          `<div class="hidden" data-failed="Connection test failed:" id="${provider}-test-result"`,
        ]);

        const blank = credentials(provider);
        assert(!blank.includes(`id="${provider}-test-btn"`));
        assertStringIncludes(
          blank,
          `<div class="hidden" data-failed="Connection test failed:" id="${provider}-test-result"`,
        );
      });

      it(`names ${label} on its save button`, () => {
        assertStringIncludes(
          credentials(provider),
          `Update ${label} credentials`,
        );
      });
    }

    // The form follows the money, not the sales switch: a provider that owns
    // payments already taken still needs its keys reachable.
    it("stays available while sales are off", () => {
      const html = render(ProviderCredentialsForm, {
        paymentProvider: null,
        ...showing("stripe"),
      });
      assertStringIncludes(html, 'id="settings-stripe"');
    });

    for (const [mode, opening, style] of [
      ["test", "Test mode:", 'class="notice warning"'],
      ["live", "Live mode:", 'class="notice"'],
      ["sandbox", "Sandbox mode:", 'class="notice warning"'],
    ] as const) {
      it(`warns that stored credentials point at the ${mode} estate`, () => {
        const html = credentials("stripe", { configured: true, mode });
        expectIncludesAll(html, [`<p ${style}>`, opening, "Stripe"]);
      });
    }

    it("says nothing about the estate when the credentials do not name one", () => {
      const html = credentials("stripe", { configured: true, mode: "unknown" });
      assert(!html.includes("mode:"));
    });

    it("says nothing about the estate until credentials are stored", () => {
      const html = credentials("stripe", { mode: "test" });
      assert(!html.includes("Test mode:"));
    });

    it("offers the sandbox switch to Square alone", () => {
      const square = credentials("square");
      const checkbox =
        square.match(/<input[^>]*name="squareSandbox"[^>]*>/)?.[0] ?? "";
      assertStringIncludes(checkbox, 'type="checkbox"');
      assert(!checkbox.includes("checked"));
      assert(!credentials("stripe").includes('name="squareSandbox"'));
      assert(!credentials("sumup").includes('name="squareSandbox"'));
    });

    it("checks the sandbox switch when Square points at its test estate", () => {
      const html = credentials("square", { mode: "sandbox" });
      const checkbox =
        html.match(/<input[^>]*name="squareSandbox"[^>]*>/)?.[0] ?? "";
      assertStringIncludes(checkbox, "checked");
    });

    it("shows the stored Square location and mask while the mode matches", () => {
      const html = render(ProviderCredentialsForm, {
        ...showing("square", { configured: true, mode: "sandbox" }),
        squareLocationId: "L_sandbox",
        squareSandboxDraft: null,
      });
      expectIncludesAll(html, [
        `value="${MASK_SENTINEL}"`,
        'value="L_sandbox"',
      ]);
      const checkbox =
        html.match(/<input[^>]*name="squareSandbox"[^>]*>/)?.[0] ?? "";
      assertStringIncludes(checkbox, "checked");
    });

    it("clears the Square mask and location when the draft switches mode", () => {
      const html = render(ProviderCredentialsForm, {
        ...showing("square", { configured: true, mode: "sandbox" }),
        squareLocationId: "L_sandbox",
        squareSandboxDraft: false,
      });
      assert(!html.includes(MASK_SENTINEL));
      assert(!html.includes("L_sandbox"));
      const checkbox =
        html.match(/<input[^>]*name="squareSandbox"[^>]*>/)?.[0] ?? "";
      assert(!checkbox.includes("checked"));
    });

    it("does not echo a credential-shaped Square Location ID", () => {
      for (const squareLocationId of ["EAAA_wrong_field", "sq0csp-EXAMPLE"]) {
        const html = render(ProviderCredentialsForm, {
          ...showing("square", { configured: true, mode: "live" }),
          squareLocationId,
        });
        assert(!html.includes(squareLocationId));
      }
    });
  });

  describe("SquareWebhookForm", () => {
    it("waits for a Square access token before asking for the webhook key", () => {
      expect(render(SquareWebhookForm, showing("square"))).toBe("");
      expect(
        render(SquareWebhookForm, showing("stripe", { configured: true })),
      ).toBe("");
    });

    it("stays available for existing Square payments while sales are off", () => {
      const html = render(SquareWebhookForm, {
        paymentProvider: null,
        ...showing("square", { configured: true }),
      });
      assertStringIncludes(html, 'id="settings-square-webhook"');
    });

    it("posts the signature key to the Square webhook route", () => {
      const html = render(
        SquareWebhookForm,
        showing("square", {
          configured: true,
        }),
      );
      expectIncludesAll(html, [
        'action="/admin/settings/square-webhook"',
        'id="settings-square-webhook"',
        '<div class="prose">',
        'href="/admin/guide#payment-setup"',
        "No webhook signature key is configured",
        "Follow the steps above to set one up",
      ]);
      assert(!html.includes(MASK_SENTINEL));
    });

    it("swaps in the configured hint once a key is stored", () => {
      const html = render(SquareWebhookForm, {
        squareWebhookConfigured: true,
        ...showing("square", { configured: true }),
      });
      expectIncludesAll(html, [
        "A webhook signature key is currently configured",
        "Enter a new key below to replace it",
      ]);
      const field = html.match(
        /<input[^>]*name="squareWebhookSignatureKey"[^>]*>/,
      )?.[0];
      assertStringIncludes(field ?? "", `value="${MASK_SENTINEL}"`);
    });
  });
});
