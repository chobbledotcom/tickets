import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { saveAttendeeAnswers } from "#db/questions/attendee-answers/save.ts";
import { ALL_SETTINGS_KEYS, settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { sendRegistrationEmails } from "#shared/email/registration.ts";
import {
  RegistrationDeliveryError,
  type RegistrationPackageFacts,
} from "#shared/registration-package-facts.ts";
import {
  runWithSubrequestBudget,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createFreeTextQuestion,
  createQuestionWithAnswer,
} from "#test-utils/db-helpers/questions.ts";
import {
  configureTestEmail,
  expectSingleTicketSvg,
} from "#test-utils/email.ts";
import { makeTestEntry } from "#test-utils/factories.ts";
import { useFetchStub } from "#test-utils/fetch-stub.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";

const setupAndSendRegistration = async (
  opts: { businessEmail?: string } = {},
  entries?: ReturnType<typeof makeTestEntry>[],
) => {
  await configureTestEmail(opts);
  return await sendRegistrationEmails(entries ?? [makeTestEntry()], "GBP");
};

/** One attachment part as the Resend request carries it. */
type SentPart = { content: string; content_id?: string; filename: string };

const createHiddenPackage = async (name: string): Promise<number> => {
  const group = await createTestGroup({ isPackage: true, name });
  await execute(
    sql`UPDATE groups SET hide_package_listings = 1 WHERE id = ${group.id}`,
  );
  return group.id;
};

describeWithEnv(
  "sendRegistrationEmails",
  {
    db: true,
    env: {
      HOST_EMAIL_API_KEY: undefined,
      HOST_EMAIL_FROM_ADDRESS: undefined,
      HOST_EMAIL_PROVIDER: undefined,
    },
  },
  () => {
    const fetch = useFetchStub();

    test("skips all emails when attendee has no email and no business email set", async () => {
      expect(
        await setupAndSendRegistration({}, [makeTestEntry({}, { email: "" })]),
      ).toEqual({ buyerFailed: false, failed: false, ownerFailed: false });
      expect(fetch.callCount()).toBe(0);
    });

    test("sends admin notification when attendee has no email but business email is set", async () => {
      await setupAndSendRegistration({ businessEmail: "admin@business.com" }, [
        makeTestEntry({}, { email: "" }),
      ]);

      expect(fetch.callCount()).toBe(1);
      const body = fetch.getFetchJsonBody();
      expect(body.to).toEqual(["admin@business.com"]);
    });

    test("skips when email not configured", async () => {
      await sendRegistrationEmails([makeTestEntry()], "GBP");
      expect(fetch.callCount()).toBe(0);
    });

    test("falls back to host email config when no DB email provider", async () => {
      Deno.env.set("HOST_EMAIL_PROVIDER", "mailgun-us");
      Deno.env.set("HOST_EMAIL_API_KEY", "key-123");
      Deno.env.set("HOST_EMAIL_FROM_ADDRESS", "noreply@example.com");
      settings.invalidateCache();
      await settings.loadKeys(ALL_SETTINGS_KEYS);

      await sendRegistrationEmails([makeTestEntry()], "GBP");

      expect(fetch.callCount()).toBe(1);
      const [url] = fetch.getFetchArgs();
      expect(url).toBe("https://api.mailgun.net/v3/example.com/messages");
    });

    test("prefers DB email provider over host email config", async () => {
      Deno.env.set("HOST_EMAIL_PROVIDER", "mailgun-us");
      Deno.env.set("HOST_EMAIL_API_KEY", "key-123");
      Deno.env.set("HOST_EMAIL_FROM_ADDRESS", "noreply@example.com");
      await setupAndSendRegistration();

      expect(fetch.callCount()).toBe(1);
      const [url] = fetch.getFetchArgs();
      expect(url).toBe("https://api.resend.com/emails");
    });

    test("sends confirmation email to attendee", async () => {
      await setupAndSendRegistration();

      expect(fetch.callCount()).toBe(1);
      const body = fetch.getFetchJsonBody();
      expect(body.to).toEqual(["jane@example.com"]);
      assertStringIncludes(body.subject, "Test Listing");
    });

    test("sends both confirmation and admin notification when business email set", async () => {
      await setupAndSendRegistration({ businessEmail: "admin@business.com" });

      expect(fetch.callCount()).toBe(2);
      const recipients = fetch.allRecipients();
      expect(recipients).toContainEqual(["jane@example.com"]);
      expect(recipients).toContainEqual(["admin@business.com"]);
    });

    test("uses each address as the other side's reply-to", async () => {
      await setupAndSendRegistration({ businessEmail: "admin@business.com" });

      const buyer = fetch.findCallBodyByRecipient("jane@example.com");
      const owner = fetch.findCallBodyByRecipient("admin@business.com");
      expect([buyer.reply_to, owner.reply_to]).toEqual([
        "admin@business.com",
        "jane@example.com",
      ]);
    });

    test("attaches the SVG ticket and an inline QR picture to the confirmation email", async () => {
      await setupAndSendRegistration();

      const body = fetch.getFetchJsonBody();
      const parts: SentPart[] = body.attachments;
      expect(parts.map((part) => part.filename)).toEqual([
        "ticket.svg",
        "ticket.png",
      ]);
      expect(parts[1]!.content_id).toBe("ticket.png");
      expect([...Uint8Array.fromBase64(parts[1]!.content).slice(0, 4)]).toEqual(
        [0x89, 0x50, 0x4e, 0x47],
      );
      assertStringIncludes(expectSingleTicketSvg(body), "<svg");
    });

    test("shows the ticket card after the message in the confirmation HTML", async () => {
      await setupAndSendRegistration();

      const body = fetch.getFetchJsonBody();
      const html = body.html;
      expectIncludesAll(html, [
        '<div style="margin:24px 0;max-width:400px;border:1px solid #ddd',
        '<img src="cid:ticket.png" alt="Ticket QR code"',
        "Qty: 1",
      ]);
      expect(html.indexOf("View your order")).toBeLessThan(
        html.indexOf("cid:ticket.png"),
      );
      assert(!html.includes("<svg"));
      expect(html.trimEnd().endsWith("</div>")).toBe(true);
    });

    test("sends a purchase-only ticket without a QR picture", async () => {
      await setupAndSendRegistration({}, [
        makeTestEntry({ purchaseOnly: true }),
      ]);

      const body = fetch.getFetchJsonBody();
      const parts: SentPart[] = body.attachments;
      expect(parts.map((part) => part.filename)).toEqual(["ticket.svg"]);
      assert(!body.html.includes("cid:"));
    });

    test("shows every ticket of a multi-listing registration", async () => {
      const entries = [
        makeTestEntry({ name: "Listing A" }, { ticket_token: "tok1" }),
        makeTestEntry({ name: "Listing B" }, { ticket_token: "tok2" }),
      ];
      await setupAndSendRegistration({}, entries);

      const body = fetch.getFetchJsonBody();
      const parts: SentPart[] = body.attachments;
      expect(parts.map((part) => part.filename)).toEqual([
        "ticket-1.svg",
        "ticket-1.png",
        "ticket-2.svg",
        "ticket-2.png",
      ]);
      expect(parts.map((part) => part.content_id)).toEqual([
        undefined,
        "ticket-1.png",
        undefined,
        "ticket-2.png",
      ]);
      expectIncludesAll(body.html, [
        '<img src="cid:ticket-1.png"',
        '<img src="cid:ticket-2.png"',
      ]);
      expect(
        body.html.match(/<\/div>\n<div style="margin:24px 0/g),
      ).toHaveLength(2);
      expect(body.html.match(/<img /g)).toHaveLength(2);
    });

    test("sends each part's content type to a provider that carries it", async () => {
      await configureTestEmail();
      await settings.update.email.provider("postmark");
      settings.invalidateCache();
      await settings.loadKeys(ALL_SETTINGS_KEYS);

      await sendRegistrationEmails([makeTestEntry()], "GBP");

      const parts: { ContentType: string; Name: string }[] =
        fetch.getFetchJsonBody().Attachments;
      expect(parts.map((part) => [part.Name, part.ContentType])).toEqual([
        ["ticket.svg", "image/svg+xml"],
        ["ticket.png", "image/png"],
      ]);
    });

    test("keeps a failed owner copy off the buyer's flag", async () => {
      await configureTestEmail({ businessEmail: "admin@business.com" });
      fetch.restubFetch(() =>
        Promise.resolve(new Response("Error", { status: 500 })),
      );

      const result = await sendRegistrationEmails(
        [makeTestEntry({}, { email: "" })],
        "GBP",
      );

      expect(result).toEqual({
        buyerFailed: false,
        failed: true,
        ownerFailed: true,
      });
    });

    test("does not attach tickets to admin notification", async () => {
      await setupAndSendRegistration({ businessEmail: "admin@business.com" });

      const body = fetch.findCallBodyByRecipient("admin@business.com");
      expect(body.attachments).toBe(undefined);
      assert(!body.html.includes("<svg"));
      assert(!body.html.includes("cid:"));
    });

    test("collapses a hidden package's tickets into one package-level SVG", async () => {
      const groupId = await createHiddenPackage("VIP Bundle");
      const entries = [
        makeTestEntry(
          { name: "Secret Seat" },
          { date: null, package_group_id: groupId, ticket_token: "pkgtok" },
        ),
        makeTestEntry(
          { name: "Secret Meal" },
          { date: null, package_group_id: groupId, ticket_token: "pkgtok" },
        ),
      ];
      await setupAndSendRegistration({}, entries);

      const decoded = expectSingleTicketSvg(fetch.getFetchJsonBody());
      assertStringIncludes(decoded, "VIP Bundle");
      assert(!decoded.includes("Secret Seat"));
      assert(!decoded.includes("Secret Meal"));
      // The title and the quantity: a package ticket carries no place or date.
      expect(decoded.match(/<text /g)).toHaveLength(2);
    });

    test("keeps a hidden package's booked date in its ticket", async () => {
      const groupId = await createHiddenPackage("Dated Bundle");
      await setupAndSendRegistration({}, [
        makeTestEntry(
          { name: "Secret Stay" },
          {
            date: "2026-08-01",
            end_date: "2026-08-03",
            package_group_id: groupId,
          },
        ),
      ]);

      const decoded = expectSingleTicketSvg(fetch.getFetchJsonBody());
      assertStringIncludes(decoded, "1 August 2026");
      assert(!decoded.includes("Secret Stay"));
    });

    test("reads only the order's answers when package displays are supplied", async () => {
      await configureTestEmail();
      const groupId = 71;
      const entry = makeTestEntry(
        { id: 72 },
        { package_group_id: groupId, ticket_token: "supplied-package" },
      );
      const facts: RegistrationPackageFacts = {
        displays: new Map([
          [groupId, { hideListings: true, name: "Supplied package" }],
        ]),
        pricingByGroup: new Map(),
      };

      // The two reads are the order's answers: one for the questions of the
      // booked listings, one for the attendees' chosen answer ids.
      expect(
        await countDatabaseCalls(2, () =>
          sendRegistrationEmails([entry], "GBP", facts),
        ),
      ).toBe(2);
      const body = fetch.getFetchJsonBody();
      assertStringIncludes(body.subject, "Supplied package");
      assert(!body.html.includes("Test Listing"));
      assert(!body.text.includes("Test Listing"));
    });

    test("sends the buyer's answers with their confirmation", async () => {
      await configureTestEmail();
      const listing = await createTestListing({ name: "Fete" });
      const attendee = await createTestAttendee(
        listing.id,
        listing.slug,
        "Booked",
        "buyer@example.com",
      );
      const choice = await createQuestionWithAnswer([listing.id]);
      const freeText = await createFreeTextQuestion([listing.id]);
      await saveAttendeeAnswers(new Map([[attendee.id, [choice.answerId]]]));

      const entry = makeTestEntry(
        { id: listing.id, name: listing.name },
        { id: attendee.id },
      );
      await sendRegistrationEmails(
        [entry],
        "GBP",
        undefined,
        new Map<`${number}`, string>([[`${freeText}`, "Arriving late"]]),
      );

      // createTestAttendee books through the real form, so its own
      // notification went out first with no answers to show. The one sent
      // here is the second fetch.
      const body = fetch.getFetchJsonBody(1);
      expectIncludesAll(body.text, [
        "Choose one: Chosen",
        "Anything else?: Arriving late",
      ]);
    });

    test("still sends admin notification when confirmation fetch fails", async () => {
      let callIndex = 0;
      fetch.restubFetch(() => {
        callIndex++;
        if (callIndex === 1) {
          return Promise.resolve(new Response("Error", { status: 500 }));
        }
        return Promise.resolve(new Response());
      });

      await setupAndSendRegistration({ businessEmail: "admin@business.com" });

      // Both calls were attempted (Promise.allSettled)
      expect(fetch.callCount()).toBe(2);
    });

    test("returns a template failure after sending the fallback", async () => {
      await configureTestEmail();
      await settings.update.email.template(
        "confirmation",
        "subject",
        "{{ subject | missing_filter }}",
      );
      settings.invalidateCache();
      await settings.loadKeys(ALL_SETTINGS_KEYS);

      const error = await sendRegistrationEmails(
        [makeTestEntry()],
        "GBP",
      ).catch((reason) => reason);

      expect(error).toBeInstanceOf(RegistrationDeliveryError);
      if (!(error instanceof RegistrationDeliveryError)) throw error;
      expect(error.reasons).toHaveLength(1);
      expect(fetch.callCount()).toBe(1);
      assertStringIncludes(fetch.getFetchJsonBody().subject, "Test Listing");
    });

    test("throws when the email subrequest allowance is exhausted", async () => {
      await configureTestEmail();
      const facts: RegistrationPackageFacts = {
        displays: new Map(),
        pricingByGroup: new Map(),
      };

      const sending = runWithSubrequestBudget(() =>
        withSubrequestAllowance({ database: 50, external: 0, total: 50 }, () =>
          sendRegistrationEmails([makeTestEntry()], "GBP", facts),
        ),
      );

      const error = await sending.catch((reason) => reason);
      expect(error).toBeInstanceOf(RegistrationDeliveryError);
      if (!(error instanceof RegistrationDeliveryError)) throw error;
      expect(error.reasons).toHaveLength(1);
      expect(error.reasons[0]).toBeInstanceOf(Error);
      if (!(error.reasons[0] instanceof Error)) throw error.reasons[0];
      assertStringIncludes(
        error.reasons[0].message,
        "Subrequest allowance exceeded",
      );
      expect(fetch.callCount()).toBe(0);
    });

    test("returns a failed delivery for a network error", async () => {
      await configureTestEmail();
      fetch.restubFetch(() => Promise.reject(new TypeError("Network error")));

      expect(await sendRegistrationEmails([makeTestEntry()], "GBP")).toEqual({
        buyerFailed: true,
        failed: true,
        ownerFailed: false,
      });
    });
  },
);
