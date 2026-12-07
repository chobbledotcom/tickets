import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { resetI18nForTest } from "#i18n";
import type { App } from "#test/blackbox/driver.ts";
import { addBooking, addListing, openApi } from "#test/blackbox/seed.ts";
import { boxTicked, loggedIn } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { useFetchStub } from "#test-utils/fetch-stub.ts";
import { withColdMessages } from "#test-utils/i18n.ts";
import {
  expectScheduledResponse,
  scheduledRequest,
  TEST_SCHEDULED_KEY,
} from "#test-utils/scheduled.ts";
import { storeSettingWithoutRefresh } from "#test-utils/settings-load.ts";
import {
  makeSumupCheckoutDue,
  stageSignedSumupCheckout,
  withSumupCheckoutStatus,
} from "#test-utils/sumup.ts";

const PROMOTION_URL = "https://tickets.chobble.com";
const SETTINGS = "/admin/settings";
const ADVANCED = "/admin/settings-advanced";
const BUSINESS_EMAIL = "owner@example.com";
const BUYER_EMAIL = "buyer@example.com";
const TEST_SEND = "/admin/settings/email/test";
const BULK_PREVIEW = "/admin/emails/preview";
const BULK_SEND = "/admin/emails/send";
const PREVIEW_NOTICE =
  "This site adds the Powered by Chobble Tickets link when it sends this email.";

const connect = async (owner: App, provider: string): Promise<void> => {
  expect(
    await owner.submit(
      ADVANCED,
      {
        emailApiKey: "test_email_key",
        emailFromAddress: "tickets@example.com",
        emailProvider: provider,
      },
      "/admin/settings/email",
    ),
  ).toMatchObject({ status: 302 });
  expect(
    await owner.submit(
      SETTINGS,
      { businessEmail: BUSINESS_EMAIL },
      "/admin/settings/business-email",
    ),
  ).toMatchObject({ status: 302 });
};

const choosePromotion = async (owner: App, checked: boolean): Promise<void> => {
  const result = await owner.submit(
    SETTINGS,
    { promoteChobbleTickets: checked ? "true" : null },
    "/admin/settings/promote-chobble-tickets",
  );
  expect(result.status).toBe(302);
};

type Capture = ReturnType<typeof useFetchStub>;

type EmailParts = { html: string; text: string };

const expectPromotion = ({ html, text }: EmailParts): void => {
  expect(html.split(`href="${PROMOTION_URL}"`)).toHaveLength(2);
  expect(html).toContain("Powered by Chobble Tickets</a>");
  expect(text.split(PROMOTION_URL)).toHaveLength(2);
  expect(text).toContain(`\nPowered by Chobble Tickets: ${PROMOTION_URL}`);
  expect(text.endsWith(PROMOTION_URL)).toBe(true);
};

const expectNoPromotion = ({ html, text }: EmailParts): void => {
  expect(html).not.toContain(PROMOTION_URL);
  expect(text).not.toContain(PROMOTION_URL);
};

const expectUnsubscribe = (
  { html, text }: EmailParts,
  url: string,
  tag = url,
): void => {
  expect(url).toMatch(/^https:\/\/[^/]+\/unsubscribe\?email=[^&\s]+$/);
  expect(html).toContain(`href="${tag}"`);
  expect(text).toContain(`Unsubscribe or manage your preferences: ${tag}`);
};

const unsubscribeIn = (html: string): string => {
  const url = html.match(/href="([^"]+\/unsubscribe\?email=[^"]+)"/)?.[1];
  if (url === undefined) throw new Error("The email has no unsubscribe link.");
  return url;
};

const readMailgun = (fetch: Capture, index: number, promoted: boolean) => {
  const form = fetch.getFetchFormBody(index);
  expect(form.getAll("o:tracking-clicks")).toEqual(promoted ? ["no"] : []);
  expect(form.get("o:tracking-opens")).toBeNull();
  expect(form.get("o:tracking")).toBeNull();
  return { html: String(form.get("html")), text: String(form.get("text")) };
};

const readJsonMessage = (fetch: Capture, index: number, bulk: boolean) => {
  const body = fetch.getFetchJsonBody(index);
  return bulk ? body[0] : body;
};

const readPostmark = (
  fetch: Capture,
  index: number,
  promoted: boolean,
  bulk: boolean,
) => {
  const message = readJsonMessage(fetch, index, bulk);
  expect(message.TrackLinks).toBe(promoted ? "None" : undefined);
  expect(message).not.toHaveProperty("TrackOpens");
  return { html: message.HtmlBody, text: message.TextBody };
};

const readSendGrid = (fetch: Capture, index: number, promoted: boolean) => {
  const body = fetch.getFetchJsonBody(index);
  expect(body.tracking_settings).toEqual(
    promoted
      ? {
          click_tracking: { enable: false, enable_text: false },
          ganalytics: { enable: false },
        }
      : undefined,
  );
  expect(body.content[0].type).toBe("text/plain");
  expect(body.content[1].type).toBe("text/html");
  return { html: body.content[1].value, text: body.content[0].value };
};

const readResend = (
  fetch: Capture,
  index: number,
  _promoted: boolean,
  bulk: boolean,
) => {
  const message = readJsonMessage(fetch, index, bulk);
  expect(Object.keys(message).toSorted()).toEqual([
    "from",
    "html",
    "subject",
    "text",
    "to",
  ]);
  return message;
};

const READ_MAIL: Record<
  string,
  (
    fetch: Capture,
    index: number,
    promoted: boolean,
    bulk: boolean,
  ) => EmailParts
> = {
  "mailgun-us": readMailgun,
  postmark: readPostmark,
  resend: readResend,
  sendgrid: readSendGrid,
};

const checkBulkUnsubscribe = (
  provider: string,
  fetch: Capture,
  parts: EmailParts,
) => {
  if (provider === "mailgun-us") {
    const value = fetch.getFetchFormBody(0).get("recipient-variables");
    const recipients = JSON.parse(String(value));
    expectUnsubscribe(
      parts,
      recipients[BUYER_EMAIL].unsub,
      "%recipient.unsub%",
    );
  } else if (provider === "sendgrid") {
    const [recipient] = fetch.getFetchJsonBody().personalizations;
    expect(recipient.to).toEqual([{ email: BUYER_EMAIL }]);
    expectUnsubscribe(parts, recipient.substitutions["-unsub-"], "-unsub-");
  } else {
    expectUnsubscribe(parts, unsubscribeIn(parts.html));
  }
};

const addBuyer = async (owner: App) => {
  const api = await openApi(owner);
  const listing = await addListing(api, { max_attendees: 5, name: "Pottery" });
  const id = await addBooking(api, listing, {
    email: BUYER_EMAIL,
    name: "Buyer",
  });
  return { id, listing };
};

const sendTestMail = async (owner: App): Promise<void> => {
  expect(await owner.submit(ADVANCED, {}, TEST_SEND)).toMatchObject({
    status: 302,
  });
};

describeWithEnv("Chobble Tickets in outbound email", { db: true }, () => {
  const fetch = useFetchStub();

  for (const [provider, readMail] of Object.entries(READ_MAIL)) {
    it(`${provider}: the next test email follows the saved choice with Site off`, async () => {
      const owner = await loggedIn();
      await connect(owner, provider);
      const site = "/admin/features/site";
      expect(await owner.submit(site, { enabled: null })).toMatchObject({
        status: 302,
      });
      const { html } = await owner.get(site);
      expect(boxTicked(html, "enabled")).toBe(false);

      await sendTestMail(owner);
      await choosePromotion(owner, true);
      await sendTestMail(owner);
      await choosePromotion(owner, false);
      await sendTestMail(owner);

      expect(fetch.callCount()).toBe(3);
      const original = readMail(fetch, 0, false, false);
      expectNoPromotion(original);
      const promoted = readMail(fetch, 1, true, false);
      expectPromotion(promoted);
      expect(promoted.html).toContain(original.html);
      expect(promoted.text).toContain(original.text);
      expect(readMail(fetch, 2, false, false)).toEqual(original);
    });

    it(`${provider}: a promoted bulk email keeps its unsubscribe link`, async () => {
      const owner = await loggedIn();
      const { listing } = await addBuyer(owner);
      await connect(owner, provider);
      if (provider === "postmark") {
        fetch.restubFetch(() =>
          Response.json([{ ErrorCode: 0, Message: "OK" }]),
        );
      }
      const draft = await owner.submit(
        `/admin/emails?listing=${listing.id}`,
        {
          body: "See our new pottery dates.",
          marketing: "1",
          subject: "Pottery",
        },
        BULK_PREVIEW,
      );
      expect(draft.location).toContain(BULK_PREVIEW);
      expect((await owner.get(BULK_PREVIEW)).html).not.toContain(
        PREVIEW_NOTICE,
      );
      await choosePromotion(owner, true);
      const preview = await owner.get(BULK_PREVIEW);
      expect(preview.html).not.toContain(PROMOTION_URL);
      expect(preview.html).toContain(PREVIEW_NOTICE);

      expect(await owner.submit(BULK_PREVIEW, {}, BULK_SEND)).toMatchObject({
        status: 302,
      });
      expect(fetch.callCount()).toBe(1);
      const sent = readMail(fetch, 0, true, true);
      expectPromotion(sent);
      expect(sent.html).toContain("See our new pottery dates.");
      expect(sent.text).toContain("See our new pottery dates.");
      checkBulkUnsubscribe(provider, fetch, sent);
    });
  }

  for (const promoted of [true, false]) {
    it(`scheduled recovery uses the saved promotion choice: ${promoted}`, async () => {
      using _env = withEnv({ SCHEDULED_TASK_KEY: TEST_SCHEDULED_KEY });
      const owner = await loggedIn();
      await connect(owner, "resend");
      const checkoutId = "co_scheduled_promotion";
      const { reference } = await stageSignedSumupCheckout(checkoutId);
      await makeSumupCheckoutDue(checkoutId);
      using _paid = withSumupCheckoutStatus(reference, "PAID");
      await choosePromotion(owner, !promoted);
      await storeSettingWithoutRefresh(
        "promote_chobble_tickets",
        String(promoted),
      );

      await withColdMessages(async () => {
        await expectScheduledResponse(await scheduledRequest(), 204);
      });

      expect(fetch.allRecipients().flat().toSorted()).toEqual([
        "alice@example.com",
        BUSINESS_EMAIL,
      ]);
      const message = fetch.findCallBodyByRecipient("alice@example.com");
      if (promoted) expectPromotion(message);
      else expectNoPromotion(message);
    });
  }

  it("keeps the product name in the public credit and outbound email", async () => {
    try {
      using _env = withEnv({ I18N_REPLACEMENTS: "ticket|booking" });
      resetI18nForTest();
      const owner = await loggedIn();
      await connect(owner, "resend");
      expect(
        await owner.submit("/admin/features/site", { enabled: "true" }),
      ).toMatchObject({ status: 302 });
      await choosePromotion(owner, true);
      const settings = await owner.get(SETTINGS);
      expect(settings.html).toContain("Promote Chobble Tickets");
      const home = await owner.get("/");
      expect(home.html).toContain("Powered by Chobble Tickets</a>");
      await sendTestMail(owner);
      expectPromotion(fetch.findCallBodyByRecipient(BUSINESS_EMAIL));
    } finally {
      resetI18nForTest();
    }
  });

  it("keeps the buyer's custom document, ticket and the owner's email", async () => {
    const owner = await loggedIn();
    const { id } = await addBuyer(owner);
    await connect(owner, "resend");
    const opening =
      '<html lang="en"><head><title>Your ticket</title></head><body><p>Your custom message.</p>';
    expect(
      await owner.submit(
        ADVANCED,
        {
          html: `<!DOCTYPE html>${opening}</BODY></html>`,
          subject: "Your pottery booking",
          text: "Your custom message.",
        },
        "/admin/settings/email-templates/confirmation",
      ),
    ).toMatchObject({ status: 302 });
    await choosePromotion(owner, true);

    const resend = `/admin/attendees/${id}/resend-notification`;
    expect(
      await owner.submit(resend, { confirmIdentifier: "Buyer" }),
    ).toMatchObject({ status: 302 });

    expect(fetch.allRecipients().flat().toSorted()).toEqual([
      BUYER_EMAIL,
      BUSINESS_EMAIL,
    ]);
    const buyer = fetch.findCallBodyByRecipient(BUYER_EMAIL);
    const admin = fetch.findCallBodyByRecipient(BUSINESS_EMAIL);
    expectPromotion(buyer);
    expectPromotion(admin);
    expect(buyer.subject).toBe("Your pottery booking");
    expect(buyer.text).toMatch(/^Your custom message\.\n/);
    expect(buyer.html).toContain(`<!DOCTYPE html>${opening}`);
    expect(buyer.html).toMatch(
      /href="https:\/\/tickets\.chobble\.com".*<\/BODY><\/html>$/s,
    );
    expect(buyer.html).toContain('src="cid:ticket.png"');
    expect(
      buyer.attachments.map(({ filename }: { filename: string }) => filename),
    ).toEqual(["ticket.svg", "ticket.png"]);
  });
});
