/**
 * Every read-only admin list and detail page renders 200 under `READ_ONLY_ENV`
 * with its expected seeded content intact, zero write forms (`POST` forms other
 * than logout), zero links to write-only routes (`new`, `edit`, `delete`,
 * `note`, write-only `actions`, and bare holiday `/:id` edit links), and zero
 * reorder controls (`[data-sortable]`, `[data-sortable-handle]`, `.col-reorder`).
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addImage, openShop } from "#test/blackbox/seed.ts";
import { formToken, READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import {
  seedAllSubjects,
  seedAnswer,
  seedAttribute,
  seedAttributeOption,
  seedQuestion,
  seedSitePage,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

/** Path tails that belong to write-only admin pages hidden in read-only mode. */
const WRITE_LINK_PATTERN = /\/(new|edit|delete|actions|note)(\?|$)/;

/** Listing and group Actions tabs stay open in read-only mode for exports. */
const READ_ONLY_ACTIONS_PATTERN = /^\/admin\/(listing|groups)\/\d+\/actions$/;

/** Bare `/:id` links that open write-only edit pages (holidays have no read-only detail view). */
const BARE_WRITE_ID_PATTERN = /^\/admin\/holidays\/\d+$/;

/** Pre-existing read-only leak tracked in #3449; remove when fixed. */
const KNOWN_READ_ONLY_LEAKS = new Set([
  "/admin/invoices links to write route /admin/invoices/new",
]);

interface ReadOnlyPageCheck {
  /** Expected seeded content strings that must still appear in read-only mode. */
  contains?: readonly string[];
  path: string;
}

/** Inspect one read-only page for status 200, positive content, and absence of write controls. */
const pageViolations = (
  { contains = [], path }: ReadOnlyPageCheck,
  html: string,
  status: number,
): string[] => {
  if (status !== 200) return [`${path} answered ${status}`];
  const root = pageRoot({ html });
  const missingContent = contains
    .filter((expected) => !html.includes(expected))
    .map((expected) => `${path} missing expected content "${expected}"`);
  const postForms = [...root.querySelectorAll("form")]
    .filter(
      (form) => (form.getAttribute("method") ?? "").toUpperCase() === "POST",
    )
    .map((form) => form.getAttribute("action") ?? "")
    .filter((action) => action !== "/admin/logout");
  const writeLinks = [...root.querySelectorAll("a[href]")]
    .map((link) => link.getAttribute("href") ?? "")
    .filter(
      (href) =>
        href.startsWith("/admin/") &&
        !READ_ONLY_ACTIONS_PATTERN.test(href) &&
        (WRITE_LINK_PATTERN.test(href) || BARE_WRITE_ID_PATTERN.test(href)),
    );
  const sortables = root.querySelectorAll(
    "[data-sortable], [data-sortable-handle], .col-reorder",
  ).length;
  return [
    ...missingContent,
    ...postForms.map((action) => `${path} has POST form ${action}`),
    ...writeLinks.map((href) => `${path} links to write route ${href}`),
    ...(sortables > 0
      ? [`${path} renders ${sortables} reorder element(s)`]
      : []),
  ].filter((violation) => !KNOWN_READ_ONLY_LEAKS.has(violation));
};

describeWithEnv(
  "blackbox > read-only admin pages",
  { db: true, storage: "local" },
  () => {
    it("serves every read-only admin list and detail page with content intact and no write or reorder controls", async () => {
      const shop = await openShop();
      const { api, app } = shop;
      const s = await seedAllSubjects(shop);

      // Seed second rows & nested records so every ordered table and nested table would show arrows/handles when writable.
      await seedAttribute(api, "Format");
      await seedAttributeOption(api, s.attributeId, "Small");
      await seedQuestion(api, "Access?");
      await seedAnswer(api, s.questionId, "Vegetarian");
      const subCatRes = await api.post("/api/admin/categories", {
        name: "Evening Shows",
        parent_category_id: s.categoryId,
      });
      expect(subCatRes.status).toBe(201);
      const subPageId = await seedSitePage(api, "Team", "team");
      expect(
        (
          await api.put(`/api/admin/site-pages/${subPageId}`, {
            parent: s.pageId,
          })
        ).status,
      ).toBe(200);
      await addImage(api, "Readonly Pic", {
        item_id: s.listing.id,
        item_type: "listing",
      });
      await app.postRaw(`/admin/site/pages/${s.pageId}/items`, {
        csrfToken: await formToken(app),
        itemId: String(s.listing.id),
        itemType: "listing",
      });

      const pages: readonly ReadOnlyPageCheck[] = [
        { path: "/admin/" },
        { contains: ["Big Show"], path: "/admin/listings" },
        { contains: ["Big Show"], path: `/admin/listing/${s.listing.id}` },
        { path: `/admin/listing/${s.listing.id}/actions` },
        { contains: ["Summer Club"], path: "/admin/groups" },
        { contains: ["Summer Club"], path: `/admin/groups/${s.groupId}` },
        { path: `/admin/groups/${s.groupId}/actions` },
        { contains: ["Ann Lee"], path: "/admin/attendees" },
        { contains: ["Ann Lee"], path: `/admin/attendees/${s.attendeeId}` },
        {
          contains: ["Stock needed", "Big Show", "No stock needed."],
          path: `/admin/attendees/${s.attendeeId}/stock`,
        },
        {
          contains: ["Shows", "Evening Shows"],
          path: "/admin/categories",
        },
        {
          contains: ["Shows", "Evening Shows"],
          path: `/admin/categories/${s.categoryId}`,
        },
        { contains: ["Size", "Format"], path: "/admin/attributes" },
        {
          contains: ["Large", "Small"],
          path: `/admin/attributes/${s.attributeId}`,
        },
        { contains: ["Diet?", "Access?"], path: "/admin/questions" },
        {
          contains: ["Vegan", "Vegetarian"],
          path: `/admin/questions/${s.questionId}`,
        },
        { contains: ["Winter Break"], path: "/admin/holidays" },
        { contains: ["/old-page"], path: "/admin/redirects" },
        { contains: ["VIP"], path: "/admin/settings/statuses" },
        {
          contains: ["<span>About Us</span>", "Team"],
          path: "/admin/site/pages",
        },
        { contains: ["Launch Day"], path: "/admin/site/news" },
        { path: "/admin/site/reviews" },
        { contains: ["Early bird"], path: "/admin/modifiers" },
        { contains: ["sam"], path: "/admin/users" },
        { contains: ["Robot key"], path: "/admin/api-keys" },
        { contains: ["Carrier"], path: "/admin/external-sources" },
        { contains: ["Van Dan"], path: "/admin/logistics" },
        { contains: ["Readonly Pic"], path: "/admin/images" },
        { contains: ["Tent"], path: "/admin/stock/items" },
        { contains: ["Tent"], path: `/admin/stock/items/${s.stockItemId}` },
        { contains: ["Shelf A1"], path: "/admin/stock/locations" },
        {
          contains: ["Shelf A1"],
          path: `/admin/stock/locations/${s.stockLocationId}`,
        },
        { contains: ["Festival tents"], path: "/admin/stock/pools" },
        {
          contains: ["Festival tents"],
          path: `/admin/stock/pools/${s.stockPoolId}`,
        },
        { path: "/admin/settings" },
        { path: "/admin/settings/account" },
        { path: "/admin/settings/advanced" },
        { path: "/admin/settings/appearance" },
        { path: "/admin/settings/emails" },
        { path: "/admin/settings/embeds" },
        { path: "/admin/settings/features" },
        { path: "/admin/settings/payment" },
        { path: "/admin/settings/terms" },
        { path: "/admin/privacy" },
        { path: "/admin/ledger" },
        { path: "/admin/calendar" },
        { path: "/admin/servicing" },
        { path: "/admin/invoices" },
        { path: "/admin/subscriptions" },
      ];

      using _readOnly = withEnv(READ_ONLY_ENV);
      const violations: string[] = [];
      for (const check of pages) {
        const page = await app.get(check.path);
        // single-assignment-ignore: accumulate violations across all read-only pages for one full report
        violations.push(...pageViolations(check, page.html, page.status));
      }
      expect(violations).toEqual([]);
    });
  },
);
