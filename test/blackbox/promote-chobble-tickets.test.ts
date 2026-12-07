import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  boxTicked,
  inputsNamed,
  loggedIn,
  pageAfter,
  type SettingsForm,
  testFormGuards,
} from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { regionOutOf } from "#test-utils/test-browser/parsing.ts";

const PROMOTION: SettingsForm = {
  action: "/admin/settings/promote-chobble-tickets",
  field: "promoteChobbleTickets",
  page: "/admin/settings",
};
const LABEL = "Powered by Chobble Tickets";
const LINK = `<small><a href="https://tickets.chobble.com" rel="noreferrer">${LABEL}</a></small>`;
const SITE = "/admin/features/site";
const BOOKING = "/ticket/reserved";

const save = (owner: App, checked: boolean, version?: string | null) =>
  pageAfter(owner, PROMOTION, {
    [PROMOTION.field]: checked ? "true" : null,
    ...(version === undefined ? {} : { settingsVersion: version }),
  });

const checked = async (owner: App): Promise<boolean> =>
  boxTicked((await owner.get(PROMOTION.page)).html, PROMOTION.field);

const footer = (html: string): string =>
  regionOutOf(html, '<footer class="site-footer">', "</footer>", "site footer");

describeWithEnv("Promote Chobble Tickets", { db: true }, () => {
  testFormGuards(PROMOTION, "true", checked, false);

  it("starts off and adds a direct footer link until the owner unticks it", async () => {
    const owner = await loggedIn();
    const visitor = createApp(inProcess);
    expect((await owner.submit(SITE, { enabled: "true" })).status).toBe(302);
    const settings = (await owner.get(PROMOTION.page)).html;
    expect(settings).toContain("Promote Chobble Tickets");
    expect(settings).toContain("Leave blank to remove custom footer text.");
    expect(boxTicked(settings, PROMOTION.field)).toBe(false);
    const home = await visitor.get("/");
    expect(home.status).toBe(200);
    expect(home.html).not.toContain(LABEL);

    expect(boxTicked(await save(owner, true), PROMOTION.field)).toBe(true);
    expect(footer((await visitor.get("/")).html)).toContain(LINK);

    await owner.submit(
      PROMOTION.page,
      { siteFooter: "**See you soon.**" },
      "/admin/settings/site-footer",
    );
    const withText = footer((await visitor.get("/listings")).html);
    expect(withText).toContain("<strong>See you soon.</strong>");
    expect(withText.endsWith(LINK)).toBe(true);

    expect(boxTicked(await save(owner, false), PROMOTION.field)).toBe(false);
    const after = footer((await visitor.get("/")).html);
    expect(after).toContain("<strong>See you soon.</strong>");
    expect(after).not.toContain(LABEL);
  });

  it("keeps the link out of admin pages, embeds and pages when the site is off", async () => {
    const owner = await loggedIn();
    const visitor = createApp(inProcess);
    await owner.submit(SITE, { enabled: "true" });
    expect(boxTicked(await save(owner, true), PROMOTION.field)).toBe(true);
    expect(footer((await visitor.get(BOOKING)).html)).toContain(LINK);
    const embed = await visitor.get("/listings?iframe=true");
    expect(embed.status).toBe(200);
    expect(embed.html).not.toContain(LABEL);
    expect((await owner.get("/admin/")).html).not.toContain(LABEL);

    await owner.submit(SITE, { enabled: null });
    const booking = await visitor.get(BOOKING);
    expect(booking.status).toBe(200);
    expect(booking.html).not.toContain(LABEL);
  });

  it("does not let a stale form restore a choice that the owner turned off", async () => {
    const owner = await loggedIn();
    const [input] = inputsNamed(
      (await owner.get(PROMOTION.page)).html,
      "settingsVersion",
    );
    const version = input?.match(/\bvalue="(\d+)"/)?.[1];
    if (version === undefined)
      throw new Error("The settings version is missing.");
    expect(boxTicked(await save(owner, true), PROMOTION.field)).toBe(true);
    expect(boxTicked(await save(owner, false), PROMOTION.field)).toBe(false);

    const stale = await save(owner, true, version);
    expect(stale).toContain(t("error.settings_changed"));
    expect(boxTicked(stale, PROMOTION.field)).toBe(false);
  });

  for (const version of [null, "not-a-version"]) {
    it(`refuses an opt-in with settings revision ${version}`, async () => {
      const page = await save(await loggedIn(), true, version);
      expect(page).toContain(t("error.settings_changed"));
      expect(boxTicked(page, PROMOTION.field)).toBe(false);
    });
  }
});
