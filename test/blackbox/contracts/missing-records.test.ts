/**
 * Every admin record route distinguishes a missing record from an unsupported
 * method. The test asks each address for both a page and a form.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import {
  ADMIN_SURFACE,
  type AdminDestinationId,
} from "#shared/admin-surface.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { followed, formToken } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const MISSING_ID = "999999";

/** Addresses whose parameter names no record: the contact history of an
 * address hash, and a backup file by name. */
const NOT_A_RECORD_IDS = new Set(["backupDownload", "contactHistory"]);

/** The scanner's JSON routes refuse a form body with 415 before they look up
 * the record. */
const JSON_IDS = new Set(["groupScan", "listingScan"]);

/** Forms that check their fields before they look up the record, so an empty
 * form goes back to the page with the field errors. */
const FIELDS_FIRST_IDS = new Set(["groupEdit", "privacyRefund", "reviewEdit"]);

/** Most views only serve GET. Most forms accept POST at the page address.
 * A tab still serves GET when the record does not exist. */
type Methods = "GET" | "POST" | "both";
const METHODS: Partial<Record<string, Methods>> = {
  attendee: "both",
  attendeeActions: "GET",
  attendeeCheckin: "both",
  attendeeEdit: "GET",
  attendeeStock: "both",
  attributeEdit: "POST",
  attributeOptionAdd: "POST",
  builtSiteCompleteDatabaseKeyRotation: "GET",
  feature: "both",
  groupScan: "POST",
  invoiceCancel: "POST",
  invoiceDelete: "POST",
  ledgerEntryDelete: "POST",
  listingAttachmentDelete: "POST",
  listingAttendeeDeleteIncomplete: "POST",
  listingDuplicate: "GET",
  listingScan: "POST",
  listingStockPoolAttach: "POST",
  newsActions: "GET",
  privacyRefund: "both",
  servicingCost: "POST",
  servicingCostReverse: "POST",
  servicingDelete: "POST",
  servicingDuplicate: "POST",
  sitePageActions: "GET",
  sitePageItemRemove: "POST",
  stockItemAccessoryDetach: "POST",
  stockItemHoldRelease: "POST",
  stockItemListingDetach: "POST",
  stockPoolListingDetach: "POST",
  subscriptionCancel: "POST",
} satisfies Partial<Record<AdminDestinationId, Methods>>;

const methodsFor = (id: string, intent: string): Methods => {
  if (
    id.endsWith("ImagesUpload") ||
    /(?:answer|attribute|Option|Image|Item)Move(?:Before|After)$/.test(id)
  )
    return "POST";
  return METHODS[id] ?? (intent === "view" ? "GET" : "both");
};

const postAnswer = (id: string, intent: string): [number, string | null] => {
  if (JSON_IDS.has(id)) return [415, null];
  if (methodsFor(id, intent) === "GET") return [405, "GET"];
  return [FIELDS_FIRST_IDS.has(id) ? 422 : 404, null];
};

const recordRoutes = Object.values(ADMIN_SURFACE.destinations).filter(
  (destination) =>
    destination.pattern.includes(":") && !NOT_A_RECORD_IDS.has(destination.id),
);

const missingPath = (pattern: string): string =>
  pattern.replaceAll(/:\w+/g, MISSING_ID);

/** The owner, with every feature turned on, so that each record route
 * looks up its record instead of answering for a feature that is off. */
const loggedIn = async (): Promise<App> => {
  const app = createApp(inProcess);
  await app.logIn();
  for (const { labelKey, slug } of ADMIN_FEATURES) {
    const sent = await app.submit(`/admin/features/${slug}`, {
      enabled: "true",
    });
    expect((await followed(app, sent)).html).toContain(
      t("features.enabled_success", { feature: t(labelKey) }),
    );
  }
  return app;
};

describeWithEnv("a record that does not exist", { db: true }, () => {
  it("keeps maintenance actions but not upgrades on built sites", () => {
    const paths = recordRoutes.map((route) => route.pattern);
    expect(paths).toContain("/admin/built-sites/:id/provision-scheduler");
    expect(paths).not.toContain("/admin/built-sites/:id/update");
  });

  it("answers 404 on a record page and names POST on a command with no page", async () => {
    const app = await loggedIn();
    for (const { id, intent, pattern } of recordRoutes) {
      const page = await app.get(missingPath(pattern));
      const postOnly = methodsFor(id, intent) === "POST";
      expect(
        [page.status, page.headers.get("allow")],
        `GET ${pattern}`,
      ).toEqual(postOnly ? [405, "POST"] : [404, null]);
    }
  });

  it("distinguishes an invalid form, a missing record and an address with no form", async () => {
    const app = await loggedIn();
    const csrfToken = await formToken(app);
    for (const { id, intent, pattern } of recordRoutes) {
      const sent = await app.postRaw(missingPath(pattern), { csrfToken });
      expect(
        [sent.status, sent.headers.get("allow")],
        `POST ${pattern}`,
      ).toEqual(postAnswer(id, intent));
    }
  });
});
