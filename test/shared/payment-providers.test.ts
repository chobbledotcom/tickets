import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { mapNotNullish } from "#fp";
import {
  isCheckoutCompletedEvent,
  PAYMENT_PROVIDER_IDS,
  PAYMENT_PROVIDERS,
  providerCheckoutFormOrigins,
  providerCredentialKey,
  providerCurrencyBlock,
  providerWebhook,
  WEBHOOK_SIGNATURE_HEADERS,
} from "#shared/payment-providers.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";
import type { PaymentProviderType } from "#types";

const messages = await allEnglishMessages();

describe("payment provider registry", () => {
  describe("providerCurrencyBlock", () => {
    it("allows a currency SumUp can charge, whatever the case", () => {
      expect(providerCurrencyBlock("sumup", "gbp")).toBeNull();
      expect(providerCurrencyBlock("sumup", "EUR")).toBeNull();
    });

    it("explains which provider cannot take which currency", () => {
      expect(providerCurrencyBlock("sumup", "JPY")).toBe(
        "SumUp cannot take payments in JPY. Choose a different payment provider.",
      );
      expect(providerCurrencyBlock("sumup", "AUD")).toBe(
        "SumUp cannot take payments in AUD. Choose a different payment provider.",
      );
    });

    it("allows any currency for a provider with no currency list", () => {
      expect(PAYMENT_PROVIDERS.stripe.currencies).toBeNull();
      expect(PAYMENT_PROVIDERS.square.currencies).toBeNull();
      for (const currency of ["JPY", "AUD", "gbp"]) {
        expect(providerCurrencyBlock("stripe", currency)).toBeNull();
        expect(providerCurrencyBlock("square", currency)).toBeNull();
      }
    });

    it("every provider takes the default GBP site currency", () => {
      for (const id of PAYMENT_PROVIDER_IDS) {
        expect(providerCurrencyBlock(id, "GBP")).toBeNull();
      }
    });

    it("takes exactly the currencies SumUp's checkout API lists", () => {
      expect([...PAYMENT_PROVIDERS.sumup.currencies].sort()).toEqual([
        "BGN",
        "BRL",
        "CHF",
        "CLP",
        "COP",
        "CZK",
        "DKK",
        "EUR",
        "GBP",
        "HRK",
        "HUF",
        "NOK",
        "PLN",
        "RON",
        "SEK",
        "USD",
      ]);
    });
  });

  it("records each provider's label and where its order rests", () => {
    expect(PAYMENT_PROVIDERS.square.label).toBe("Square");
    expect(PAYMENT_PROVIDERS.square.orderCarrier).toBe("sealed-bundle");
    expect(PAYMENT_PROVIDERS.stripe.label).toBe("Stripe");
    expect(PAYMENT_PROVIDERS.stripe.orderCarrier).toBe("sealed-bundle");
    expect(PAYMENT_PROVIDERS.sumup.label).toBe("SumUp");
    expect(PAYMENT_PROVIDERS.sumup.orderCarrier).toBe("staged-row");
  });

  it("lists the providers in the order operators see them", () => {
    expect(PAYMENT_PROVIDER_IDS).toEqual(["square", "stripe", "sumup"]);
  });

  describe("isCheckoutCompletedEvent", () => {
    const COMPLETED = {
      square: ["payment.updated"],
      stripe: [
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
      ],
      sumup: ["CHECKOUT_STATUS_CHANGED"],
    } as const;

    // Pinned literally, not read back from the registry: an extra event would
    // settle a delivery that never reported a paid session.
    for (const id of PAYMENT_PROVIDER_IDS) {
      it(`${id} declares exactly its completion events`, () => {
        expect(PAYMENT_PROVIDERS[id].checkoutCompletedEventTypes).toEqual(
          COMPLETED[id],
        );
      });
    }

    // Every provider's completion events, asked of every provider: only the
    // provider that sends an event reads it as a completed checkout.
    const askings = PAYMENT_PROVIDER_IDS.flatMap((asked) =>
      PAYMENT_PROVIDER_IDS.flatMap((sender) =>
        COMPLETED[sender].map((event) => ({ asked, event, sender })),
      ),
    );
    for (const { asked, event, sender } of askings) {
      it(`${asked} ${asked === sender ? "reads" : "ignores"} ${event}`, () => {
        expect(isCheckoutCompletedEvent(asked, event)).toBe(asked === sender);
      });
    }
  });

  it("declares no webhook for SumUp, which sends none", () => {
    expect(PAYMENT_PROVIDERS.sumup.webhook).toBeNull();
  });

  it("lists the signature header of every provider that signs webhooks", () => {
    expect(WEBHOOK_SIGNATURE_HEADERS).toEqual([
      "x-square-hmacsha256-signature",
      "stripe-signature",
    ]);
  });

  describe("every provider fact is declared exactly once", () => {
    it("names the checkout origins the buyer's form posts to", () => {
      for (const id of PAYMENT_PROVIDER_IDS) {
        // A provider with no origins would get `form-action 'self'`, and the
        // browser would block the buyer's redirect to its hosted checkout.
        expect(providerCheckoutFormOrigins(id, false).length).toBeGreaterThan(
          0,
        );
        expect(providerCheckoutFormOrigins(id, true).length).toBeGreaterThan(0);
      }
    });

    // Pinned literally for the same reason as the origins below: the
    // credentials form masks this field and the save route reads the mask
    // back out of it, so an empty name would quietly break both.
    it("names the form field each provider's secret arrives in", () => {
      expect(
        Object.fromEntries(
          PAYMENT_PROVIDER_IDS.map((id) => [
            id,
            PAYMENT_PROVIDERS[id].secretField,
          ]),
        ),
      ).toEqual({
        square: "squareAccessToken",
        stripe: "stripeSecretKey",
        sumup: "sumupApiKey",
      });
    });

    it("names the settings key each provider's credential is stored under", () => {
      expect(
        Object.fromEntries(
          PAYMENT_PROVIDER_IDS.map((id) => [id, providerCredentialKey(id)]),
        ),
      ).toEqual({
        square: "square_access_token",
        stripe: "stripe_secret_key",
        sumup: "sumup_api_key",
      });
    });

    // Pinned literally, not read back from the registry: these origins are
    // what lets a buyer's form reach the hosted checkout, so a test that
    // compares the registry with itself would pass on an empty one.
    it("names Square's checkout hosts, and moves only the API ones", () => {
      expect(providerCheckoutFormOrigins("square", false)).toEqual([
        "https://square.link",
        "https://checkout.square.site",
        "https://*.squarecdn.com",
        "https://geoissuer.cardinalcommerce.com",
        "https://connect.squareup.com",
        "https://pci-connect.squareup.com",
        "https://api.squareup.com",
      ]);
      expect(providerCheckoutFormOrigins("square", true)).toEqual([
        "https://square.link",
        "https://checkout.square.site",
        "https://*.squarecdn.com",
        "https://geoissuer.cardinalcommerce.com",
        "https://connect.squareupsandbox.com",
        "https://pci-connect.squareupsandbox.com",
        "https://api.squareupsandbox.com",
      ]);
    });

    it("names the single checkout host of each card provider", () => {
      expect(providerCheckoutFormOrigins("stripe", false)).toEqual([
        "https://checkout.stripe.com",
      ]);
      expect(providerCheckoutFormOrigins("sumup", false)).toEqual([
        "https://checkout.sumup.com",
        "https://pay.sumup.com",
      ]);
    });

    it("falls back to the live origins for a provider with no sandbox", () => {
      expect(providerCheckoutFormOrigins("stripe", true)).toEqual(
        providerCheckoutFormOrigins("stripe", false),
      );
      expect(providerCheckoutFormOrigins("square", true)).not.toEqual(
        providerCheckoutFormOrigins("square", false),
      );
    });

    it("declares a refund capability for every provider", () => {
      for (const id of PAYMENT_PROVIDER_IDS) {
        assertArrayIncludes(
          ["keyed", "keyless"],
          [PAYMENT_PROVIDERS[id].refundCapability],
        );
      }
    });

    it("lists exactly the headers of the providers that send webhooks", () => {
      const headers = PAYMENT_PROVIDER_IDS.map(
        (id) => providerWebhook(id)?.signatureHeader,
      ).filter((header) => header !== undefined);
      expect(WEBHOOK_SIGNATURE_HEADERS).toEqual(headers);
    });

    it("gives every webhook provider its own copy for a domain change", () => {
      const keys = mapNotNullish(
        (id: PaymentProviderType) => providerWebhook(id)?.domainChangeFixKey,
      )(PAYMENT_PROVIDER_IDS);

      expect(keys).toEqual([
        "settings.domain_warning.square",
        "settings.domain_warning.stripe",
      ]);
      for (const key of keys) {
        expect(Object.keys(messages)).toContain(key);
        expect(messages[key]).toMatch(/\S/);
      }
    });
  });
});
