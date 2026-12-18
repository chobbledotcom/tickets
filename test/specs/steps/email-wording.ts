import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { defaultEmailTemplate } from "#templates/email/defaults.ts";
import type { EmailContent } from "#templates/email/shared.ts";
import { openAdminPage, scenarioBrowser } from "#test/specs/support/browser.ts";
import { settingsCopy } from "#test/specs/support/email-provider.ts";
import {
  BOXES_WITH_A_DEFAULT,
  emailTheSiteWouldSend,
  firstFixedWordsOf,
  ownerWrites,
  SITES_OWN_WORDING,
  subjectShownBehindTheBox,
  templatePagePath,
  threeParts,
  whatTheBoxCarries,
  wordingKeptFor,
  wordingTheBoxesWouldSend,
} from "#test/specs/support/email-wording.ts";
import { expectFormFlashBanner } from "#test/specs/support/flash.ts";
import {
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** The two emails, under the words the story uses for them. */
const WHICH_EMAIL = { admin: "admin", confirmation: "confirmation" } as const;

type WhichEmail = keyof typeof WHICH_EMAIL;

/** A story's table of wording, read as the three parts the form offers. The
 * table must name all three. A row left out or misspelled is not a part the
 * owner wrote as empty, and the step that reads the wording back would agree
 * with the same gap and pass. */
const wordingFrom = (table: {
  rowsHash(): Record<string, string>;
}): EmailContent => {
  const rows = table.rowsHash();
  const written = threeParts((part) => {
    const row = rows[part];
    if (row === undefined) throw new Error(`This table names no ${part}`);
    return row;
  });
  const stray = Object.keys(rows).find((row) => !(row in written));
  if (stray) throw new Error(`An email has no ${stray} to write`);
  return written;
};

/** Wording an owner might plausibly have saved earlier. */
const WROTE_EARLIER: EmailContent = {
  html: "<p>Earlier wording</p>",
  subject: "Earlier subject",
  text: "Earlier wording",
};

Given(
  "the owner has written their own confirmation email",
  function (this: TicketsWorld): Promise<void> {
    return ownerWrites(this, "confirmation", WROTE_EARLIER, {
      throughTheForm: false,
    });
  },
);

When(
  "the owner writes the {word} email as:",
  function (
    this: TicketsWorld,
    which: WhichEmail,
    table: { rowsHash(): Record<string, string> },
  ): Promise<void> {
    return ownerWrites(this, WHICH_EMAIL[which], wordingFrom(table));
  },
);

When(
  "the owner opens their email template settings",
  async function (this: TicketsWorld): Promise<void> {
    await openAdminPage(this, templatePagePath("confirmation"));
  },
);

const templatePages = async (
  world: TicketsWorld,
): Promise<Record<"admin" | "confirmation", TestBrowser["page"]>> => ({
  admin: (await openAdminPage(world, templatePagePath("admin"))).page,
  confirmation: (await openAdminPage(world, templatePagePath("confirmation")))
    .page,
});

Then(
  "both email templates are offered by name",
  async function (this: TicketsWorld): Promise<void> {
    const pages = await templatePages(this);
    assertStringIncludes(
      pages.confirmation.html,
      await settingsCopy("settings.advanced.confirmation_email"),
    );
    assertStringIncludes(
      pages.admin.html,
      await settingsCopy("settings.advanced.admin_notification_email"),
    );
  },
);

Then(
  "the boxes say to leave them blank for the site's own wording",
  async function (this: TicketsWorld): Promise<void> {
    const pages = await templatePages(this);
    const hint = await settingsCopy("settings.advanced.leave_blank_default");
    for (const { box, which } of BOXES_WITH_A_DEFAULT) {
      expect(whatTheBoxCarries(pages[which], box).hint).toBe(hint);
    }
  },
);

Then(
  "the site's own wording shows through the empty boxes",
  async function (this: TicketsWorld): Promise<void> {
    for (const which of ["confirmation", "admin"] as const) {
      // Read from that email's own form. Both subjects sit on the same page,
      // so a page-wide search passes with the two swapped, and each owner
      // reads the wrong default behind their subject box.
      expect(await subjectShownBehindTheBox(this, which)).toBe(
        defaultEmailTemplate(which).subject,
      );
      // "Behind" and not "in": every box is empty until the owner writes in
      // it. A page that filled one in would store the site's own wording as
      // the owner's the first time they pressed Save.
      expect(await wordingTheBoxesWouldSend(this, which)).toEqual(
        SITES_OWN_WORDING,
      );
    }
  },
);

Then(
  "there is a way to start from the site's own wording",
  async function (this: TicketsWorld): Promise<void> {
    const pages = await templatePages(this);
    const label = await settingsCopy("settings.advanced.edit_default_template");
    for (const { box, part, which } of BOXES_WITH_A_DEFAULT) {
      assertStringIncludes(pages[which].html, label);
      assertStringIncludes(pages[which].html, `data-fill-default="${box}"`);
      expect(whatTheBoxCarries(pages[which], box).fillsInWith).toBe(
        defaultEmailTemplate(which)[part],
      );
    }
  },
);

const TEMPLATE_SAVED_COPY: Record<WhichEmail, string> = {
  admin: "Admin notification email template updated",
  confirmation: "Confirmation email template updated",
};

Then(
  "the {word} email is kept exactly as it was written",
  async function (this: TicketsWorld, which: WhichEmail): Promise<void> {
    const email = WHICH_EMAIL[which];
    const told = expectFormFlashBanner(
      scenarioBrowser(this),
      `settings-email-tpl-${email}`,
      templatePagePath(email),
      "success",
      TEMPLATE_SAVED_COPY[email],
    );
    expect(told).toBe(TEMPLATE_SAVED_COPY[email]);
    // Whatever the last table said, read back out of the store. Comparing all
    // three parts at once means a subject kept without its bodies fails.
    expect(await wordingKeptFor(email)).toEqual(
      requiredWorldValue(this.wordingWritten, "the wording written"),
    );
  },
);

Then(
  "the {word} email goes back to the site's own wording",
  async function (this: TicketsWorld, which: WhichEmail): Promise<void> {
    const email = WHICH_EMAIL[which];
    // Nothing of the owner's own left on file...
    expect(await wordingKeptFor(email)).toEqual(SITES_OWN_WORDING);
    // ...and the email that would go out is the site's again, not a blank one.
    // Clearing the boxes and falling back are two separate things, and a story
    // about what the site sends has to see the second one happen.
    const sent = await emailTheSiteWouldSend(email);
    for (const part of ["subject", "html", "text"] as const) {
      expect(sent[part]).not.toBe("");
      // And the site's own wording for THIS email. The two emails' defaults
      // open with different words, so a blank render, the other email's
      // wording, or a mixed-up part all fail here.
      assertStringIncludes(
        sent[part],
        firstFixedWordsOf(defaultEmailTemplate(email)[part]),
      );
    }
  },
);

Then(
  "the owner is told the template syntax is wrong",
  function (this: TicketsWorld): void {
    expectFormFlashBanner(
      scenarioBrowser(this),
      "settings-email-tpl-confirmation",
      templatePagePath("confirmation"),
      "error",
      "Invalid template syntax in subject",
    );
  },
);
