import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import {
  boxTicked,
  CHOBBLE_CREDIT_FORM,
  chobbleCreditFields,
  inputsNamed,
  loggedIn,
  pageAfter,
  redirectOf,
  refusedPage,
  send,
} from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { regionOutOf } from "#test-utils/test-browser/parsing.ts";

const LABEL = "Powered by Chobble Tickets";
const LINK = `<small><a href="https://tickets.chobble.com" rel="noreferrer">${LABEL}</a></small>`;
const SITE = "/admin/features/site";
const BOOKING = "/ticket/reserved";

const save = (owner: App, site: boolean, emails: boolean) =>
  pageAfter(owner, CHOBBLE_CREDIT_FORM, chobbleCreditFields({ emails, site }));

const refusedOptIn = async (
  owner: App,
  site: boolean,
  version: string | null,
) => {
  const response = await send(owner, CHOBBLE_CREDIT_FORM, {
    ...chobbleCreditFields({ emails: true, site }),
    settingsVersion: version,
  });
  const page = refusedPage(response, 409);
  expect(page.html).toContain(t("error.settings_changed"));
  expect(page.html).toContain("Open the latest version");
  if (version !== null) {
    const [revision] = inputsNamed(page.html, "settingsVersion");
    expect(revision).toContain(`value="${version}"`);
  }
  return choices((await owner.get(CHOBBLE_CREDIT_FORM.page)).html);
};

const choices = (html: string) => ({
  emails: boxTicked(html, "chobbleCreditInEmails"),
  site: boxTicked(html, CHOBBLE_CREDIT_FORM.field),
});

const bookTicket = async (owner: App, visitor: App): Promise<string> => {
  const api = await openApi(owner);
  const { id, slug } = await addListing(api, {
    max_attendees: 5,
    name: "Pottery",
  });
  const booked = await visitor.submit(`/ticket/${slug}`, {
    email: "buyer@example.com",
    name: "Buyer",
    [`quantity${id}`]: "1",
  });
  const reserved = await visitor.get(redirectOf(booked));
  const link = reserved.html.match(/href="(\/t\/[^"]+)"/)?.[1];
  if (link === undefined) throw new Error("The booking gave no ticket link.");
  return link;
};

const footer = (html: string): string =>
  regionOutOf(html, '<footer class="site-footer">', "</footer>", "site footer");

describeWithEnv("Promote Chobble Tickets", { db: true }, () => {
  it("starts off and adds a direct footer link until the owner unticks it", async () => {
    const owner = await loggedIn();
    const visitor = createApp(inProcess);
    expect((await owner.submit(SITE, { enabled: "true" })).status).toBe(303);
    const settings = (await owner.get(CHOBBLE_CREDIT_FORM.page)).html;
    expect(settings).toContain("Bottom of site");
    expect(settings).toContain("Bottom of emails");
    expect(choices(settings)).toEqual({ emails: false, site: false });
    const home = await visitor.get("/");
    expect(home.status).toBe(200);
    expect(home.html).not.toContain(LABEL);

    expect(choices(await save(owner, true, false))).toEqual({
      emails: false,
      site: true,
    });
    expect(footer((await visitor.get("/")).html)).toContain(LINK);

    await owner.submit(
      "/admin/settings/appearance",
      { siteFooter: "**See you soon.**" },
      "/admin/settings/site-footer",
    );
    const withText = footer((await visitor.get("/listings")).html);
    expect(withText).toContain("<strong>See you soon.</strong>");
    expect(withText.endsWith(LINK)).toBe(true);

    expect(choices(await save(owner, false, true))).toEqual({
      emails: true,
      site: false,
    });
    const after = footer((await visitor.get("/")).html);
    expect(after).toContain("<strong>See you soon.</strong>");
    expect(after).not.toContain(LABEL);
  });

  it("keeps the link on booking and ticket pages with Site off, but not in admin or embeds", async () => {
    const owner = await loggedIn();
    const visitor = createApp(inProcess);
    await owner.submit(SITE, { enabled: "true" });
    const ticketPath = await bookTicket(owner, visitor);
    expect(choices(await save(owner, true, true))).toEqual({
      emails: true,
      site: true,
    });
    expect(footer((await visitor.get(BOOKING)).html)).toContain(LINK);
    const embed = await visitor.get("/listings?iframe=true");
    expect(embed.status).toBe(200);
    expect(embed.html).not.toContain(LABEL);
    expect((await owner.get("/admin/")).html).not.toContain(LABEL);

    await owner.submit(SITE, { enabled: null });
    const booking = await visitor.get(BOOKING);
    expect(booking.status).toBe(200);
    expect(footer(booking.html)).toContain(LINK);
    const ticket = await visitor.get(ticketPath);
    expect(ticket.status).toBe(200);
    expect(footer(ticket.html)).toContain(LINK);
  });

  it("does not let a stale form replace either saved choice", async () => {
    const owner = await loggedIn();
    const [input] = inputsNamed(
      (await owner.get(CHOBBLE_CREDIT_FORM.page)).html,
      "settingsVersion",
    );
    const version = input?.match(/\bvalue="(\d+)"/)?.[1];
    if (version === undefined)
      throw new Error("The settings version is missing.");
    await save(owner, true, false);
    expect(await refusedOptIn(owner, false, version)).toEqual({
      emails: false,
      site: true,
    });
  });

  for (const version of [null, "not-a-version"]) {
    it(`refuses an opt-in with settings revision ${version}`, async () => {
      const owner = await loggedIn();
      expect(await refusedOptIn(owner, true, version)).toEqual({
        emails: false,
        site: false,
      });
    });
  }
});
