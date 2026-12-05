import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import {
  expectBuyerRefusalWithoutStaffPanel,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { logLogged, useDebugLogSpy } from "#test-utils/debug-log.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { webhookMeta } from "#test-utils/factories.ts";
import {
  paidSession,
  stubSessionRetrieval,
} from "#test-utils/payment-session.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  createTestEditorSession,
  getTestSession,
  requestAsSession,
} from "#test-utils/session.ts";
import { setupStripe } from "#test-utils/settings.ts";

/** The return URL as the browser lands on it, without or with a reload count. */
const visitReturn = (wait?: string): Request =>
  new Request(
    `http://localhost/payment/success?session_id=cs_unpaid${
      wait === undefined ? "" : `&wait=${wait}`
    }`,
  );

/** The page the success redirect answers with. */
const redirectAnswer = (request: Request): Promise<Response> =>
  withRequestContext(() => handleRequest(request));

/** The waiting page, as a narrow answer. */
const waitingPageOf = async (response: Response): Promise<string> => {
  expect(response.status).toBe(200);
  return await response.text();
};

describeWithEnv(
  "a return that lands before the payment is confirmed",
  { db: true },
  () => {
    // The waiting page speaks through debug output, so capture it.
    const debugSpy = useDebugLogSpy();
    const errors = setupErrorSpy();

    const unpaidProvider = (): Promise<Disposable> =>
      stubSessionRetrieval(
        paidSession("cs_unpaid", {
          metadata: webhookMeta({ name: "Still Going" }),
          paymentStatus: "unpaid",
        }),
      );

    test("shows the waiting page instead of an error", async () => {
      await setupStripe();
      using _provider = await unpaidProvider();

      const result = await redirectAnswer(visitReturn());

      const page = await waitingPageOf(result);
      expectIncludesAll(page, [
        "We have not received your payment yet",
        "If you have paid, your order confirmation will be sent to you by email.",
        'href="/payment/success?session_id=cs_unpaid"',
        "Check again",
      ]);
      assert(!page.includes("Payment verification failed"));
      // A normal provider state is not an outage: a debug line, not an error.
      expect(logLogged(debugSpy, "not confirmed yet")).toBe(true);
      expect(errors.contains("E_PAYMENT_SESSION")).toBe(false);
    });

    test("reloads itself while the window is open, then stops", async () => {
      await setupStripe();
      using _provider = await unpaidProvider();

      // The first visit carries no count, so the reload window opens at zero.
      const first = await redirectAnswer(visitReturn());
      const eighth = await redirectAnswer(visitReturn("8"));
      const ninth = await redirectAnswer(visitReturn("9"));
      const atTheLimit = await redirectAnswer(visitReturn("10"));

      // Each reload carries one count up, so a tab left open stops itself.
      // The URL lives in an HTML attribute, so its & reads as &amp;.
      assertStringIncludes(
        await waitingPageOf(first),
        "url=/payment/success?session_id=cs_unpaid&amp;wait=1",
      );
      assertStringIncludes(await waitingPageOf(eighth), "&amp;wait=9");
      assertStringIncludes(await waitingPageOf(ninth), "&amp;wait=10");
      const page = await waitingPageOf(atTheLimit);
      assert(!page.includes("http-equiv="));
      assert(!page.includes("This page will keep checking for you."));
      assertStringIncludes(page, "Check again");
    });

    test("keeps a forged reload count inside the window", async () => {
      await setupStripe();
      using _provider = await unpaidProvider();

      const forged = await redirectAnswer(visitReturn("banana"));
      const negative = await redirectAnswer(visitReturn("-3"));
      const huge = await redirectAnswer(visitReturn("9999"));

      // Every unreadable value, including a negative one, opens a fresh
      // window of one reload.
      assertStringIncludes(await waitingPageOf(forged), "&amp;wait=1");
      assertStringIncludes(await waitingPageOf(negative), "&amp;wait=1");
      assert(!(await waitingPageOf(huge)).includes("http-equiv="));
    });

    test("hands an owner the diagnostics beside the waiting page", async () => {
      await setupStripe();
      using _provider = await unpaidProvider();
      const request = requestAsSession(
        "/payment/success?session_id=cs_unpaid",
        await getTestSession(),
      );

      const result = await redirectAnswer(request);

      const page = await waitingPageOf(result);
      expectIncludesAll(page, [
        "Staff diagnostics",
        "cs_unpaid",
        // The row markup (label, then value) cannot pass because the session id
        // carries the word, so this reads the status itself, not the id.
        "Payment status</strong> unpaid",
        "3-D Secure",
      ]);
    });

    test("keeps the buyer's page free of staff detail", async () => {
      await setupStripe();
      using _provider = await unpaidProvider();

      const result = await redirectAnswer(visitReturn());

      await expectBuyerRefusalWithoutStaffPanel(
        result,
        "We have not received your payment yet",
      );
    });

    test("keeps the panel away from a logged-in editor", async () => {
      await setupStripe();
      using _provider = await unpaidProvider();
      const editorCookie = (await createTestEditorSession()).cookie;

      const result = await redirectAnswer(
        new Request("http://localhost/payment/success?session_id=cs_unpaid", {
          headers: { cookie: editorCookie },
        }),
      );

      await expectBuyerRefusalWithoutStaffPanel(
        result,
        "We have not received your payment yet",
      );
    });
  },
);
