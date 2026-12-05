/**
 * Browser contract for Stripe hosted checkout in stripe.ts.
 *
 * Proves that `stripe.payHostedCheckout` fills card details, unchecks Link
 * opt-in, submits, and follows the return URL on both Stripe's iframe-based
 * Guacamole/Habanero checkout (`/g/pay/...`) and the classic top-level page
 * (`/c/pay/...`).
 *
 * Runs under `deno task test:screenshot-contract` (Chromium required),
 * never in the main suite or the nightly harness.
 */

import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  withContractBrowser,
  withRoutedCheckoutPage,
} from "#e2e/providers/routed-page.ts";
import { stripe } from "#e2e/providers/stripe.ts";

const APP_BASE_URL = "https://sandbox-app.example.test";
const GUACAMOLE_SESSION = "cs_test_cannedguacamole123";
const CLASSIC_SESSION = "cs_test_cannedclassic456";
const GUACAMOLE_URL = `https://checkout.stripe.com/g/pay/${GUACAMOLE_SESSION}`;
const CLASSIC_URL = `https://checkout.stripe.com/c/pay/${CLASSIC_SESSION}`;
const HABANERO_IFRAME_URL =
  "https://js.stripe.com/v3/elements-inner-habanero-canned.html";

const GUACAMOLE_OUTER_HTML = `<!doctype html>
<html data-checkout-variant="guacamole">
<title>Stripe Checkout</title>
<body>
  <iframe title="Secure embedded form frame" src="${HABANERO_IFRAME_URL}" style="width:420px;height:640px;border:0"></iframe>
  <script>
    window.addEventListener("message", (event) => {
      if (event.data && event.data.type === "canned-paid") {
        window.location.href = "${APP_BASE_URL}/payment/success?session_id=${GUACAMOLE_SESSION}";
      }
    });
  </script>
</body>
</html>`;

const habaneroIframeHtml = (linkControlHtml: string): string => `<!doctype html>
<body>
  <form id="payment-form">
    <input name="number" autocomplete="cc-number" />
    <input name="expiry" autocomplete="cc-exp" />
    <input name="cvc" autocomplete="cc-csc" />
    <input name="name" autocomplete="cc-name" />
    <input name="postalCode" autocomplete="billing postal-code" />
    ${linkControlHtml}
    <button type="submit" data-testid="payment-form-submit-button">Pay $1.37</button>
  </form>
  <p id="error"></p>
  <script>
    let typedKeys = 0;
    document.querySelectorAll('#payment-form input[autocomplete]').forEach((el) => {
      el.addEventListener("keydown", () => { typedKeys += 1; });
    });
    const toggle = document.querySelector('button[role="switch"]');
    if (toggle) {
      toggle.addEventListener("click", () => {
        const next = toggle.getAttribute("aria-checked") !== "true";
        toggle.setAttribute("aria-checked", String(next));
      });
    }
    document.getElementById("payment-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const number = form.querySelector('input[name="number"]').value.replace(/\\s+/g, "");
      const expiry = form.querySelector('input[name="expiry"]').value.trim();
      const cvc = form.querySelector('input[name="cvc"]').value.trim();
      const name = form.querySelector('input[name="name"]').value.trim();
      const postal = form.querySelector('input[name="postalCode"]').value.trim();
      const checkbox = form.querySelector('input[name="linkOptIn"]');
      const switchBtn = form.querySelector('button[role="switch"]');
      const linkChecked = checkbox
        ? checkbox.checked
        : switchBtn?.getAttribute("aria-checked") === "true";
      if (typedKeys === 0 || number !== "4242424242424242" || !expiry || cvc !== "123" || !name || postal !== "42424" || linkChecked) {
        document.getElementById("error").textContent = "invalid form state";
        return;
      }
      window.parent.postMessage({ type: "canned-paid" }, "*");
    });
  </script>
</body>`;

const HABANERO_CHECKBOX_HTML = habaneroIframeHtml(
  '<label><input type="checkbox" name="linkOptIn" checked /> Save info</label>',
);

const HABANERO_SWITCH_HTML = habaneroIframeHtml(
  '<div><button type="button" role="switch" aria-checked="true" aria-labelledby="Field-linkOptInLabel">Toggle</button><span id="Field-linkOptInLabel">Save info</span></div>',
);

const CLASSIC_HTML = `<!doctype html>
<title>Stripe Checkout</title>
<body>
  <form id="classic-form">
    <input id="cardNumber" name="cardNumber" />
    <input id="cardExpiry" name="cardExpiry" />
    <input id="cardCvc" name="cardCvc" />
    <input id="billingName" name="billingName" />
    <input id="billingPostalCode" name="billingPostalCode" />
    <label><input type="checkbox" id="enableStripePass" name="enableStripePass" checked /> Save info</label>
    <button type="submit" data-testid="hosted-payment-submit-button">Pay $1.37</button>
  </form>
  <script>
    document.getElementById("classic-form").addEventListener("submit", (event) => {
      event.preventDefault();
      if (document.getElementById("enableStripePass").checked) return;
      window.location.href = "${APP_BASE_URL}/payment/success?session_id=${CLASSIC_SESSION}";
    });
  </script>
</body>`;

/** Stub the Stripe API reads used after the browser returns. */
const stubStripeSessionFetch = (
  expectedSessionId: string,
  mode: "payment" | "subscription",
): Disposable =>
  stub(globalThis, "fetch", (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (
      mode === "subscription" &&
      url ===
        "https://api.stripe.com/v1/invoices/in_test_canned?expand[]=payments"
    ) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            payments: {
              data: [
                {
                  payment: {
                    payment_intent: "pi_test_sub_canned",
                    type: "payment_intent",
                  },
                  status: "paid",
                },
              ],
            },
          }),
          {
            headers: { "content-type": "application/json" },
            status: 200,
          },
        ),
      );
    }
    expect(url).toBe(
      `https://api.stripe.com/v1/checkout/sessions/${expectedSessionId}`,
    );
    const body =
      mode === "subscription"
        ? {
            invoice: "in_test_canned",
            mode: "subscription",
            payment_intent: null,
            subscription: "sub_test_canned",
          }
        : { mode: "payment", payment_intent: "pi_test_canned" };
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
  });

/** Drive `stripe.payHostedCheckout` against canned routed pages and verify result. */
const assertHostedCheckoutCompletes = async (
  startUrl: string,
  sessionId: string,
  routes: Readonly<Record<string, string>>,
  mode: "payment" | "subscription" = "payment",
): Promise<void> => {
  using _api = stubStripeSessionFetch(sessionId, mode);
  await withContractBrowser((browser) =>
    withRoutedCheckoutPage(
      browser,
      startUrl,
      (route) => {
        const url = route.request().url();
        const matched = routes[url];
        if (matched !== undefined) {
          return route.fulfill({ body: matched, contentType: "text/html" });
        }
        if (url.startsWith(`${APP_BASE_URL}/payment/success`)) {
          return route.fulfill({
            body: "<!doctype html><title>Success</title><p>Paid</p>",
            contentType: "text/html",
          });
        }
        return route.abort();
      },
      async (page) => {
        const result = await stripe.payHostedCheckout(page, {
          baseUrl: APP_BASE_URL,
          secrets: { secretKey: "sk_test_canned" },
          serverLogPath: "unused.log",
        });
        expect(result).toEqual({
          checkoutSessionId: sessionId,
          paymentIntentId:
            mode === "subscription" ? "pi_test_sub_canned" : "pi_test_canned",
          provider: "stripe",
          returnUrl: `${APP_BASE_URL}/payment/success?session_id=${sessionId}`,
          ...(mode === "subscription"
            ? { subscriptionId: "sub_test_canned" }
            : {}),
        });
      },
    ),
  );
};

const GUACAMOLE_CASES: readonly [string, string, "payment" | "subscription"][] =
  [
    [
      "completes payment inside the cross-origin Guacamole/Habanero iframe with Link checkbox",
      HABANERO_CHECKBOX_HTML,
      "payment",
    ],
    [
      "completes payment inside Guacamole/Habanero iframe with Link switch toggle",
      HABANERO_SWITCH_HTML,
      "payment",
    ],
    [
      "completes subscription checkout inside Guacamole/Habanero iframe",
      HABANERO_CHECKBOX_HTML,
      "subscription",
    ],
  ];

describe("Stripe hosted checkout browser contract", () => {
  for (const [label, iframeHtml, mode] of GUACAMOLE_CASES) {
    test(label, () =>
      assertHostedCheckoutCompletes(
        GUACAMOLE_URL,
        GUACAMOLE_SESSION,
        {
          [GUACAMOLE_URL]: GUACAMOLE_OUTER_HTML,
          [HABANERO_IFRAME_URL]: iframeHtml,
        },
        mode,
      ),
    );
  }

  test("still completes payment on the classic top-level Stripe Checkout page", () =>
    assertHostedCheckoutCompletes(CLASSIC_URL, CLASSIC_SESSION, {
      [CLASSIC_URL]: CLASSIC_HTML,
    }));
});
