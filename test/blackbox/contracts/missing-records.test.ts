/**
 * Every admin address for one record answers 404 to the owner when the record
 * does not exist, for a page and for a form. The addresses come from the admin
 * surface, so a new record route is asked as soon as it is declared.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { ADMIN_SURFACE } from "#shared/admin-surface.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { formToken } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const MISSING_ID = "999999";

/** Addresses whose parameter names no record: the contact history of an
 * address hash, and a backup file by name. */
const NOT_A_RECORD_IDS = new Set(["backupDownload", "contactHistory"]);

/** The scanner's JSON routes refuse a form body with 400 before they look up
 * the record. */
const JSON_IDS = new Set([
  "groupScan",
  "groupScanCache",
  "groupScanSearch",
  "listingScan",
  "listingScanCache",
  "listingScanSearch",
]);

/** Forms that check their fields before they look up the record, so an empty
 * form goes back to the page with the field errors. */
const FIELDS_FIRST_IDS = new Set([
  "answerAdd",
  "attributeOptionAdd",
  "groupEdit",
  "privacyRefund",
  "reviewEdit",
]);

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
    if (sent.location === null) throw new Error(`${slug} did not redirect.`);
    expect((await app.get(sent.location)).html).toContain(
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

  it("every record page answers 404", async () => {
    const app = await loggedIn();
    const wrong: string[] = [];
    for (const destination of recordRoutes) {
      const page = await app.get(missingPath(destination.pattern));
      if (page.status !== 404) {
        wrong.push(`GET ${destination.pattern} answered ${page.status}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("every record form answers 404", async () => {
    const app = await loggedIn();
    const token = await formToken(app);
    const wrong: string[] = [];
    for (const destination of recordRoutes) {
      const { status } = await app.postRaw(missingPath(destination.pattern), {
        csrfToken: token,
      });
      const expected = JSON_IDS.has(destination.id)
        ? 400
        : FIELDS_FIRST_IDS.has(destination.id)
          ? 302
          : 404;
      if (status !== expected) {
        wrong.push(
          `POST ${destination.pattern} answered ${status}, wanted ${expected}`,
        );
      }
    }
    expect(wrong).toEqual([]);
  });
});
