/** An organiser fills the site with example data and looks around. */

import { Then, When } from "@cucumber/cucumber";
import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { t } from "#i18n";
import { DEMO_LISTING_NAMES, DEMO_NAMES } from "#shared/demo/samples.ts";
import { openAdminPage, scenarioBrowser } from "#test/specs/support/browser.ts";
import { fillInAndSend } from "#test/specs/support/form-controls.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { fieldValueOnPage, openAttendeeEditor } from "#test-utils/e2e.ts";

/** The listing of the draft that opens the page. Every example listing is
 * free, so it lists its customers with an ordinary Edit link. */
const exampleListing = (): string => DEMO_LISTING_NAMES[0]!;

When(
  "the organiser previews the example data and creates it",
  async function (this: TicketsWorld): Promise<void> {
    // The page is opened before its button names are looked up: the seeds
    // wording only joins the catalog when the seeds page first loads.
    const browser = await openAdminPage(this, "/admin/seeds");
    await fillInAndSend(browser, {}, t("admin.seeds.preview_button"));
    await fillInAndSend(browser, {}, t("admin.seeds.create"));
  },
);

Then(
  "they are told {int} listing(s), {int} group(s), {int} review(s), and {int} customer(s) were created",
  function (
    this: TicketsWorld,
    listings: number,
    groups: number,
    reviews: number,
    attendees: number,
  ): void {
    assertStringIncludes(
      scenarioBrowser(this).pageText,
      t("admin.seeds.created", { attendees, groups, listings, reviews }),
    );
  },
);

Then(
  "an example listing is on the dashboard",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await openAdminPage(this, "/admin");
    assertStringIncludes(browser.pageText, exampleListing());
  },
);

When(
  "the organiser opens an example attendee's record from that listing",
  async function (this: TicketsWorld): Promise<void> {
    // Every way in is followed, not built: the dashboard's listing link, the
    // listing's list of attendees, then the Edit link beside the attendee.
    const browser = scenarioBrowser(this);
    await browser.clickLink(exampleListing());
    await browser.visit(`${browser.currentUrl}/attendees`);
    await openAttendeeEditor(browser);
  },
);

Then(
  "the record offers the attendee's example name to edit",
  function (this: TicketsWorld): void {
    // The name box holding a real example name proves the attendee's locked
    // details were opened and read back, not merely that a box rendered.
    assertArrayIncludes(DEMO_NAMES, [
      fieldValueOnPage(scenarioBrowser(this), "name"),
    ]);
  },
);
