/**
 * What each admin page shows of its place in the admin: the nav links that
 * are lit, whether the section sub-nav is open, and the guide section that
 * the footer links. A page names its route, and the route decides all three.
 * The owner opens every admin page that needs no record, then the pages of a
 * listing, a group, and a booking, and each page must match this table.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { mapParallel } from "#fp";
import { ADMIN_SURFACE } from "#shared/admin-surface.ts";
import type { App } from "#test/blackbox/driver.ts";
import {
  addShopRecords,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** The lit links, then whether the section sub-nav is open, then the guide
 * section of the footer. A dash means none. */
const faceOf = (html: string): string => {
  const lit = new Set(
    [...html.matchAll(/<a class="active" href="([^"]+)"/g)].map(
      (match) => match[1],
    ),
  );
  const guide = html.match(
    /class="guide-footer"><a [^>]*href="[^#"]+#([^"]+)"/,
  );
  return [
    lit.size === 0 ? "-" : [...lit].join(" > "),
    html.includes("admin-subnav") ? "sub-nav" : "no sub-nav",
    guide?.[1] ?? "-",
  ].join(" | ");
};

/** Every admin task either stays inline or names its fields with a legend. */
const expectNamedForms = (path: string, html: string): void => {
  for (const [form, tag] of html.matchAll(/(<form\b[^>]*>)[\s\S]*?<\/form>/g)) {
    const classes = tag?.match(/\bclass="([^"]*)"/)?.[1]?.split(/\s+/);
    if (!classes?.includes("inline")) {
      expect(form, `${path}: ${tag}`).toMatch(
        /<fieldset\b[^>]*>\s*<legend\b[^>]*>[^<\s]/,
      );
    }
  }
};

/** Routes that answer a file or a fragment, not a page. */
const NOT_PAGES = new Set([
  "backupDownload",
  "calendarExport",
  "imageOptions",
  "listingsCsv",
]);

/** The address of every route that needs no record. */
const pathsWithoutARecord = (): [string, string][] =>
  Object.values(ADMIN_SURFACE.destinations)
    .filter((route) => !route.pattern.includes(":") && !NOT_PAGES.has(route.id))
    .map((route): [string, string] => [route.pattern, route.pattern]);

/** The face of each page that answers one, by the address that names it. */
const facesOf = async (
  app: App,
  pages: readonly [string, string][],
): Promise<Record<string, string>> => {
  const answers = await mapParallel(
    async ([key, path]: readonly [string, string]) =>
      [key, await app.get(path)] as const,
  )(pages);
  return Object.fromEntries(
    answers
      .filter(
        ([, page]) =>
          page.status === 200 && page.html.includes('id="main-nav"'),
      )
      .map(([key, page]) => {
        expectNamedForms(key, page.html);
        return [key, faceOf(page.html)];
      }),
  );
};

/* jscpd:ignore-start -- static data, not code */
const PAGES_WITHOUT_A_RECORD: Record<string, string> = {
  "/admin/": "/admin/ | no sub-nav | dashboard",
  "/admin/api-keys": "/admin/users > /admin/api-keys | sub-nav | api",
  "/admin/api-keys/docs": "/admin/users > /admin/api-keys | sub-nav | -",
  "/admin/attendees": "/admin/attendees | sub-nav | attendees",
  "/admin/attendees/new":
    "/admin/attendees > /admin/attendees/new | sub-nav | -",
  "/admin/attributes":
    "/admin/settings > /admin/attributes | sub-nav | listings",
  "/admin/attributes/new":
    "/admin/settings > /admin/attributes > /admin/attributes/new | sub-nav | -",
  "/admin/backup": "/admin/settings > /admin/backup | sub-nav | backups",
  "/admin/calendar": "/admin/calendar | sub-nav | calendar",
  // The import page marks its own Import link. It marked only Listings before.
  "/admin/catalog/import":
    "/admin/listings > /admin/catalog/import | sub-nav | import-export",
  "/admin/categories": "/admin/categories | sub-nav | categories",
  "/admin/categories/new":
    "/admin/categories > /admin/categories/new | sub-nav | -",
  "/admin/debug": "/admin/settings | no sub-nav | settings",
  "/admin/deliveries":
    "/admin/calendar > /admin/deliveries | sub-nav | logistics",
  "/admin/emails": "/admin/settings > /admin/emails | sub-nav | bulk-email",
  "/admin/external-sources":
    "/admin/settings > /admin/external-sources | sub-nav | external-sources",
  "/admin/formatting": "- | no sub-nav | -",
  "/admin/groups": "/admin/groups | sub-nav | packages",
  "/admin/groups/new": "/admin/groups > /admin/groups/new | sub-nav | -",
  "/admin/guide": "/admin/guide | no sub-nav | -",
  "/admin/holidays": "/admin/settings > /admin/holidays | sub-nav | holidays",
  "/admin/images": "- | no sub-nav | images",
  "/admin/invoices": "/admin/invoices | no sub-nav | -",
  // The new invoice page marks Invoices. It marked nothing before.
  "/admin/invoices/new": "/admin/invoices | no sub-nav | -",
  "/admin/ledger": "/admin/ledger | no sub-nav | ledger",
  "/admin/listing-defaults":
    "/admin/settings > /admin/listing-defaults | sub-nav | listings",
  "/admin/listing/new": "/admin/listings > /admin/listing/new | sub-nav | -",
  "/admin/listings": "/admin/listings | sub-nav | listings",
  "/admin/log": "- | no sub-nav | activity-log",
  "/admin/logistics":
    "/admin/settings > /admin/logistics | sub-nav | logistics",
  "/admin/logistics/run-sheet":
    "/admin/settings > /admin/logistics | sub-nav | logistics",
  "/admin/logout": "- | no sub-nav | -",
  "/admin/migrate/rebuild-payment-references": "- | no sub-nav | -",
  "/admin/modifiers": "/admin/modifiers | sub-nav | modifiers",
  "/admin/modifiers/new":
    "/admin/modifiers > /admin/modifiers/new | sub-nav | -",
  "/admin/privacy": "/admin/settings > /admin/privacy | sub-nav | data-privacy",
  "/admin/questions":
    "/admin/settings > /admin/questions | sub-nav | questions",
  "/admin/questions/new":
    "/admin/settings > /admin/questions > /admin/questions/new | sub-nav | -",
  "/admin/redirects": "/admin/settings > /admin/redirects | sub-nav | settings",
  "/admin/redirects/new":
    "/admin/settings > /admin/redirects > /admin/redirects/new | sub-nav | -",
  "/admin/scanner": "/admin/ | no sub-nav | -",
  "/admin/schema": "/admin/settings | no sub-nav | settings",
  "/admin/servicing": "/admin/servicing | sub-nav | servicing",
  "/admin/servicing/new":
    "/admin/servicing > /admin/servicing/new | sub-nav | -",
  "/admin/sessions": "/admin/users > /admin/sessions | sub-nav | login",
  "/admin/settings": "/admin/settings | sub-nav | settings",
  "/admin/settings/account":
    "/admin/settings > /admin/settings/account | sub-nav | settings",
  "/admin/settings/address-lookup":
    "/admin/settings > /admin/settings/address-lookup | sub-nav | settings",
  "/admin/settings/advanced":
    "/admin/settings > /admin/settings/advanced | sub-nav | settings",
  "/admin/settings/appearance":
    "/admin/settings > /admin/settings/appearance | sub-nav | settings",
  "/admin/settings/business-email":
    "/admin/settings > /admin/settings/business-email | sub-nav | settings",
  "/admin/settings/calendar-feeds":
    "/admin/settings > /admin/settings/calendar-feeds | sub-nav | settings",
  "/admin/settings/dashboard-type":
    "/admin/settings > /admin/settings/dashboard-type | sub-nav | settings",
  "/admin/settings/email-templates":
    "/admin/settings > /admin/settings/email-templates | sub-nav | settings",
  "/admin/settings/email-templates/admin":
    "/admin/settings > /admin/settings/email-templates | sub-nav | settings",
  "/admin/settings/embeds":
    "/admin/settings > /admin/settings/embeds | sub-nav | settings",
  "/admin/settings/features":
    "/admin/settings > /admin/settings/features | sub-nav | settings",
  "/admin/settings/payment":
    "/admin/settings > /admin/settings/payment | sub-nav | settings",
  "/admin/settings/promote-chobble-tickets":
    "/admin/settings > /admin/settings/promote-chobble-tickets | sub-nav | settings",
  "/admin/settings/show-public-api":
    "/admin/settings > /admin/settings/show-public-api | sub-nav | settings",
  "/admin/settings/sms-gateway":
    "/admin/settings > /admin/settings/sms-gateway | sub-nav | settings",
  "/admin/settings/statuses":
    "/admin/settings > /admin/settings/statuses | sub-nav | attendee-statuses",
  "/admin/settings/table-columns":
    "/admin/settings > /admin/settings/table-columns | sub-nav | settings",
  "/admin/settings/terms":
    "/admin/settings > /admin/settings/terms | sub-nav | settings",
  "/admin/site": "/admin/site | sub-nav | public-site",
  "/admin/site/contact":
    "/admin/site > /admin/site/contact | sub-nav | public-site",
  "/admin/site/listings":
    "/admin/site > /admin/site/listings | sub-nav | public-site",
  "/admin/site/news": "/admin/site > /admin/site/news | sub-nav | -",
  "/admin/site/news/new": "/admin/site > /admin/site/news | sub-nav | -",
  "/admin/site/order":
    "/admin/site > /admin/site/order | sub-nav | public-site",
  "/admin/site/pages": "/admin/site > /admin/site/pages | sub-nav | -",
  "/admin/site/pages/new": "/admin/site > /admin/site/pages | sub-nav | -",
  "/admin/site/reviews":
    "/admin/site > /admin/site/reviews | sub-nav | settings",
  "/admin/site/reviews/new": "/admin/site > /admin/site/reviews | sub-nav | -",
  "/admin/sms": "/admin/ | no sub-nav | sms",
  "/admin/stock/items": "/admin/stock/items | sub-nav | warehouse",
  "/admin/stock/items/new": "/admin/stock/items | sub-nav | -",
  "/admin/stock/locations":
    "/admin/stock/items > /admin/stock/locations | sub-nav | warehouse",
  "/admin/stock/locations/new":
    "/admin/stock/items > /admin/stock/locations | sub-nav | -",
  "/admin/subscriptions": "/admin/subscriptions | no sub-nav | -",
  "/admin/update": "- | no sub-nav | software-updates",
  "/admin/users": "/admin/users | sub-nav | user-classes",
  "/admin/users/new": "/admin/users > /admin/users/new | sub-nav | -",
};

const PAGES_OF_RECORDS: Record<string, string> = {
  "/admin/attendee/:id/note": "/admin/attendees | no sub-nav | -",
  "/admin/attendees/:id": "/admin/attendees | no sub-nav | -",
  "/admin/attendees/:id/delete": "/admin/ | no sub-nav | -",
  "/admin/groups/:id": "/admin/groups | no sub-nav | -",
  "/admin/groups/:id/deactivate": "/admin/groups | no sub-nav | -",
  "/admin/groups/:id/delete": "/admin/groups | sub-nav | -",
  "/admin/groups/:id/duplicate": "/admin/groups | sub-nav | -",
  "/admin/listing/:id": "/admin/listings | no sub-nav | -",
  "/admin/listing/:id/deactivate": "/admin/ | no sub-nav | -",
  "/admin/listing/:id/delete": "/admin/ | no sub-nav | -",
  "/admin/listing/:id/note": "/admin/listings | no sub-nav | -",
  "/admin/listing/:id/qr": "/admin/listings | no sub-nav | -",
};
/* jscpd:ignore-end */

describeWithEnv("the face of each admin page", { db: true }, () => {
  it("every page that needs no record", async () => {
    const app = await loggedInWithFeatures();
    const faces = await facesOf(app, pathsWithoutARecord());
    expect(faces).toEqual(PAGES_WITHOUT_A_RECORD);
  });

  it("the pages of a listing, a group, and a booking", async () => {
    const app = await loggedInWithFeatures();
    const api = await openApi(app);
    const { attendeeId, groupId, listing } = await addShopRecords(api);
    const records = [
      ["/admin/listing/", listing.id],
      ["/admin/groups/", groupId],
      ["/admin/attendee", attendeeId],
    ] as const;
    const pages = Object.keys(PAGES_OF_RECORDS).map(
      (pattern): [string, string] => {
        const record = records.find(([prefix]) => pattern.startsWith(prefix));
        if (record === undefined) throw new Error(`No record for ${pattern}`);
        return [pattern, pattern.replace(":id", String(record[1]))];
      },
    );
    expect(await facesOf(app, pages)).toEqual(PAGES_OF_RECORDS);
  });
});
