import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { hmacHash } from "#crypto/hashing.ts";
import { openCheckoutBundle } from "#db/checkout-bundles.ts";
import { queryOne } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { makeCreateCheckoutSession } from "#payment/checkout-session.ts";
import type { CheckoutTextAnswers } from "#shared/booking-intent.ts";
import type { CheckoutIntent } from "#shared/payments.ts";
import { extractSessionMetadata } from "#shared/session-metadata.ts";
import type { CreatePaymentLinkInput } from "#shared/square/client.ts";
import { squarePaymentProvider } from "#shared/square-provider.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  configureSquare,
  linkResult,
  withSquareClient,
} from "#test-utils/square/fixtures.ts";

const intent = (textAnswers?: CheckoutTextAnswers): CheckoutIntent => ({
  address: "",
  date: null,
  email: "buyer@example.com",
  items: [
    {
      listingId: 1,
      name: "Fete",
      quantity: 1,
      slug: "fete",
      unitPrice: 1000,
    },
  ],
  name: "Buyer",
  phone: "",
  special_instructions: "",
  ...(textAnswers ? { textAnswers } : {}),
});

describeWithEnv("checkout session creation", { db: true }, () => {
  test("refuses a subscription order that the provider cannot take, before any request", async () => {
    const create = spy(() =>
      Promise.resolve({ id: "cs_never", url: "https://pay.example" }),
    );
    const square = makeCreateCheckoutSession(
      "square",
      create,
      (result) => result.id,
      (result) => result.url,
    );
    const order = intent();
    const subscribed = {
      ...order,
      items: order.items.map((item) => ({
        ...item,
        recurring: { interval: "month" as const, price: 500 },
      })),
    };

    expect(await square(subscribed, "https://site")).toEqual({
      error: t("payment.error.subscription_needs_stripe"),
    });
    expect(create.calls.length).toBe(0);
  });

  test("keeps Square checkout text only in its linked sealed order", async () => {
    await configureSquare({ locationId: "L_test" });
    const orderId = "sq_sealed_text";
    const textAnswers = { booking: [{ questionId: 7, text: "Coming by bus" }] };
    const wire = await withSquareClient(
      linkResult(orderId, "https://sq.link"),
      async ({ checkoutCreate }) => {
        const result = await squarePaymentProvider.createCheckoutSession(
          intent(textAnswers),
          "https://site",
        );
        expect(result).toMatchObject({ sessionId: orderId });
        return (checkoutCreate.calls[0]!.args[0] as CreatePaymentLinkInput)
          .order.metadata;
      },
    );
    expect(JSON.stringify(wire)).not.toContain("Coming by bus");
    expect(await queryOne(sql`SELECT id FROM strings LIMIT 1`)).toBeNull();
    expect(
      await queryOne(
        sql`SELECT 1 FROM checkout_bundles WHERE session_index = ${await hmacHash(orderId)}`,
      ),
    ).not.toBeNull();
    expect(
      await openCheckoutBundle(extractSessionMetadata(wire).bundle),
    ).toMatchObject({
      record: { checkout_text_answers: JSON.stringify(textAnswers) },
      status: "opened",
    });
  });
});
