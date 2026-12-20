import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  expectFlash,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectRedirect,
  inputNamed,
} from "#test-utils/assertions.ts";
import { hasCheckedInput } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { useFeatures } from "#test-utils/settings.ts";

describeWithEnv("server (admin site order)", { db: true }, () => {
  useFeatures("site");
  describe("GET /admin/site/order", () => {
    it("shows order editor when authenticated", async () => {
      const response = await adminGet("/admin/site/order");
      await expectHtmlResponse(
        response,
        200,
        "Order page",
        "orderEnabled",
        "Enable order page",
        "orderIntroText",
      );
    });

    it("warns when there are no bookable listings", async () => {
      const response = await adminGet("/admin/site/order");
      const html = await response.text();
      assertStringIncludes(html, "no bookable listings");
    });

    it("counts every active, visible listing", async () => {
      const { createTestListing } = await import(
        "#test-utils/db-helpers/listings.ts"
      );
      await createTestListing({ name: "Mug", purchaseOnly: true });
      await createTestListing({ name: "Regular Ticket" });
      const response = await adminGet("/admin/site/order");
      const html = await response.text();
      assertStringIncludes(html, "2 listings will be shown");
      assert(!html.includes("no bookable listings"));
    });

    it("uses the singular for a single listing", async () => {
      const { createTestListing } = await import(
        "#test-utils/db-helpers/listings.ts"
      );
      await createTestListing({ name: "Solo" });
      const response = await adminGet("/admin/site/order");
      const html = await response.text();
      assertStringIncludes(html, "1 listing will be shown");
    });

    it("displays existing intro text", async () => {
      await settings.update.orderIntroText("Pick your items");
      const response = await adminGet("/admin/site/order");
      const html = await response.text();
      assertStringIncludes(html, "Pick your items");
    });

    it("greys the intro text box until the order page is on", async () => {
      const off = await (await adminGet("/admin/site/order")).text();
      assertStringIncludes(inputNamed(off, "orderIntroText"), "disabled");
      assert(!off.includes('action="/admin/site/order"'));

      await settings.update.orderEnabled(true);
      const on = await (await adminGet("/admin/site/order")).text();
      assert(!inputNamed(on, "orderIntroText").includes("disabled"));
      assertStringIncludes(on, 'action="/admin/site/order"');
    });

    it("reflects the enabled state in the checkbox", async () => {
      await settings.update.orderEnabled(true);
      const response = await adminGet("/admin/site/order");
      const html = await response.text();
      expect(hasCheckedInput(html, "orderEnabled", "true")).toBe(true);
    });
  });

  describe("POST /admin/site/order", () => {
    it("saves the order intro text", async () => {
      const { response } = await adminFormPost("/admin/site/order", {
        orderIntroText: "Browse our range",
      });
      expectRedirectWithFlash(
        "/admin/site/order",
        "Order page updated",
      )(response);
      expect(settings.orderIntroText).toBe("Browse our range");
    });

    it("rejects intro text exceeding max length", async () => {
      const { response } = await adminFormPost("/admin/site/order", {
        orderIntroText: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
      });
      await expectFlashRedirect(
        "/admin/site/order",
        expect.stringContaining(
          `Order intro must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
        ),
        false,
      )(response);
    });
  });

  describe("POST /admin/site/order/toggle", () => {
    it("enables the order page", async () => {
      const { response } = await adminFormPost("/admin/site/order/toggle", {
        orderEnabled: "true",
      });
      expectRedirect(response, "/admin/site/order");
      expectFlash(response, "Order page enabled");
      expect(settings.orderEnabled).toBe(true);
    });

    it("disables the order page when the box is unchecked", async () => {
      await settings.update.orderEnabled(true);
      const { response } = await adminFormPost("/admin/site/order/toggle", {});
      expectRedirect(response, "/admin/site/order");
      expectFlash(response, "Order page disabled");
      expect(settings.orderEnabled).toBe(false);
    });
  });
});
