import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { DomainPaymentWebhookWarning } from "#templates/admin/settings/domain-payment-warning.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import type { PaymentProviderType } from "#types";

const renderWarning = (paymentProvider: PaymentProviderType): string =>
  String(
    DomainPaymentWebhookWarning({
      existingPaymentProvider: paymentProvider,
      paymentProviderRecoveryNeeded: false,
    }),
  );

describe("domain payment webhook warning", () => {
  it("is hidden when the provider has no webhook", () => {
    expect(
      DomainPaymentWebhookWarning({
        existingPaymentProvider: null,
        paymentProviderRecoveryNeeded: false,
      }),
    ).toBeNull();
    expect(
      DomainPaymentWebhookWarning({
        existingPaymentProvider: "sumup",
        paymentProviderRecoveryNeeded: false,
      }),
    ).toBeNull();
  });

  it("links to provider recovery before a domain change", () => {
    const html = String(
      DomainPaymentWebhookWarning({
        existingPaymentProvider: null,
        paymentProviderRecoveryNeeded: true,
      }),
    );
    expectIncludesAll(html, [
      "Choose the provider for existing payments",
      "</strong> <a",
      'href="/admin/settings/payment#settings-payment-provider-recovery"',
    ]);
  });

  it("links Square users to their webhook settings", () => {
    const html = renderWarning("square");

    expectIncludesAll(html, [
      "<strong>Changing your domain changes your payment webhook URL.</strong> Your payment provider",
      'href="/admin/settings/payment#settings-square-webhook"',
    ]);
    assert(!html.includes('href="/admin/settings/payment#settings-stripe"'));
  });

  it("links Stripe users to their webhook settings", () => {
    const html = renderWarning("stripe");

    expectIncludesAll(html, [
      "Changing your domain changes your payment webhook",
      'href="/admin/settings/payment#settings-stripe"',
    ]);
    assert(
      !html.includes('href="/admin/settings/payment#settings-square-webhook"'),
    );
  });
});
