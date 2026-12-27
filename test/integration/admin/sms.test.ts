/**
 * Technical contracts for the SMS routes, beside the story
 * `@story:attendees.sending-somebody-a-text`.
 *
 * The story owns the organiser's journey: the queue count, the warnings that
 * replace the compose form, sending a text and being told, the history, and
 * the refusals a real send can reach.
 *
 * These tests cover malformed targets, message limits and draft recovery.
 * They also check the gateway id for inbound replies and a failure to record
 * contact history after the gateway accepts the text.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { countRows, getDb } from "#db/client.ts";
import { hashPhone } from "#db/contact-preferences.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { getSmsMessageByProviderId } from "#features/sms/db.ts";
import { SMS_MESSAGE_MAX_LENGTH } from "#features/sms/message-limit.ts";
import { inProcess, type Target } from "#test/blackbox/driver.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import {
  expectErrorFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createBooking,
  createTestAttendeeDirect,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

const PHONE = "+447700900123";
const OVERLONG_MESSAGE = "x".repeat(SMS_MESSAGE_MAX_LENGTH + 1);

const configureGateway = async (): Promise<void> => {
  await settings.update.smsGatewayPassphrase("pass-1");
  await settings.update.smsGatewayUsername("user");
  await settings.update.smsGatewayPassword("pw");
};

const setup = async (phone = PHONE) => {
  const listing = await createTestListing({
    maxAttendees: 100,
    thankYouUrl: "https://example.com",
  });
  const { attendee } = await createTestAttendeeDirect(
    listing.id,
    "Jane Doe",
    "jane@example.com",
    1,
    phone,
  );
  return {
    attendee,
    form: { attendee: String(attendee.id), listing: String(listing.id) },
    listing,
  };
};

const queuedLog = async (attendeeId: number) =>
  (await getAttendeeActivityLog(attendeeId)).some((e) =>
    e.message.includes("SMS queued"),
  );

/** Nothing left the site for this person: nothing waiting in the queue, and
 * nothing in their log saying a text went. Either one alone would miss a
 * half-done send — a queued row with no log line, or a log line with no row. */
const expectNothingSent = async (attendeeId: number): Promise<void> => {
  expect(await countRows("sms_messages")).toBe(0);
  expect(await queuedLog(attendeeId)).toBe(false);
};

const rejectOverlongMessage = async (form: {
  attendee: string;
  listing: string;
}) => {
  const post = await adminFormPost("/admin/sms", {
    ...form,
    message: OVERLONG_MESSAGE,
  });
  expectErrorFlash(post.response, "A message must be 1000 characters or fewer");
  return post;
};

const expectDraft = async (
  { cookie, response }: { cookie: string; response: Response },
  message: string,
  target: Target = inProcess,
): Promise<void> => {
  const page = await followRedirectWithFlash(response, target, cookie);
  const root = pageRoot(await page.text());
  expect(root.querySelector('textarea[name="message"]')?.textContent).toBe(
    message,
  );
};

describeWithEnv("admin sms", { db: true }, () => {
  it("GET returns 404 for an unknown attendee", async () => {
    const response = await adminGet("/admin/sms?listing=1&attendee=999");
    expect(response.status).toBe(404);
  });

  it("GET treats malformed target ids as no target", async () => {
    await configureGateway();
    await setup();
    const response = await adminGet("/admin/sms?listing=1x&attendee=1");
    const html = await response.text();

    expect(response.status).toBe(200);
    assertStringIncludes(html, "Messages awaiting delivery:");
    assert(!html.includes("Send a text message"));
  });

  it("returns an overlong message for correction without a send", async () => {
    await configureGateway();
    const { attendee, form } = await setup();
    using fetchStub = stubFetch(new Response('{"id":"msg-9"}'));
    await expectDraft(await rejectOverlongMessage(form), OVERLONG_MESSAGE);
    expect(fetchStub.calls).toHaveLength(0);
    await expectNothingSent(attendee.id);
  });

  it("restores a refused text once without another gateway call", async () => {
    await configureGateway();
    const { attendee, form } = await setup();
    using gateway = stubFetch(new Response("Denied", { status: 403 }));
    const message = "Jane & Joe\nMeet at <Gate A> </textarea>";
    const post = await adminFormPost("/admin/sms", { ...form, message });
    expectErrorFlash(post.response, "Message could not be queued");
    await expectDraft(post, message);
    await expectDraft(post, "");
    expect(gateway.calls).toHaveLength(1);
    await expectNothingSent(attendee.id);
  });

  it("keeps the draft off another customer or listing", async () => {
    await configureGateway();
    const { attendee, listing } = await setup();
    const other = await createTestListing();
    const created = await assertJson(
      createBooking(listing.id, {
        lines: [
          { listingId: listing.id, quantity: 1 },
          { listingId: other.id, quantity: 1 },
        ],
        phone: "+447700900124",
      }),
      201,
    );
    using gateway = stubFetch(new Response('{"id":"msg-9"}'));
    for (const [key, id] of [
      ["attendee", attendee.id],
      ["listing", other.id],
    ] as const) {
      const post = await rejectOverlongMessage({
        attendee: String(created.attendee.id),
        listing: String(listing.id),
      });
      await expectDraft(post, "", (request) => {
        const url = new URL(request.url);
        url.searchParams.set(key, String(id));
        return inProcess(new Request(url, request));
      });
    }
    expect(gateway.calls).toHaveLength(0);
  });

  it("does not choose a draft from two submitted messages", async () => {
    await configureGateway();
    const { attendee, form } = await setup();
    using gateway = stubFetch(new Response('{"id":"msg-9"}'));
    const post = await adminFormPost("/admin/sms", {
      ...form,
      message: ["First", "Second"],
    });
    await expectDraft(post, "");
    expect(gateway.calls).toHaveLength(0);
    await expectNothingSent(attendee.id);
  });

  it("records the gateway id against the customer and clears the draft", async () => {
    // The webhook that reports delivery or carries a reply knows only the
    // gateway's own id, so this row is the only way back to the person.
    await configureGateway();
    const { attendee, form } = await setup();
    using gateway = stubFetch(new Response('{"id":"msg-9"}'));
    const sent = await adminFormPost("/admin/sms", {
      ...form,
      message: "x".repeat(SMS_MESSAGE_MAX_LENGTH),
    });
    await expectDraft(sent, "");
    expect(gateway.calls).toHaveLength(1);

    const row = await getSmsMessageByProviderId("msg-9");
    expect(row).not.toBeNull();
    expect(row?.attendee_id).toBe(attendee.id);
  });

  it("POST still succeeds when the contact-history write throws", async () => {
    await configureGateway();
    const { attendee, form } = await setup();
    // Seed an undecryptable stats_blob for this phone contact so recordContacts
    // throws when it tries to update the per-phone history — the exact failure
    // that must not be allowed to flip an already-sent text into an error.
    await getDb().execute(sql`INSERT INTO contact_preferences (contact_hash, stats_blob) VALUES (${await hashPhone(PHONE)}, 'corrupt-blob')
            ON CONFLICT(contact_hash) DO UPDATE SET stats_blob = 'corrupt-blob'`);
    using _fetch = stubFetch(new Response('{"id":"msg-9"}'));
    const { response } = await adminFormPost("/admin/sms", {
      ...form,
      message: "Hello Jane",
    });
    expect(response.status).toBe(302);

    // The gateway accepted the text, so the id→attendee map is recorded and the
    // send is logged as queued; the stats failure must not surface as a "could
    // not be queued" error that would prompt the operator to resend.
    expect(await getSmsMessageByProviderId("msg-9")).not.toBeNull();
    const log = await getAttendeeActivityLog(attendee.id);
    expect(log.some((e) => e.message.includes("queued for Jane Doe"))).toBe(
      true,
    );
    expect(log.some((e) => e.message.includes("could not be queued"))).toBe(
      false,
    );
  });

  it("POST does not report a failed send when recording the gateway id throws", async () => {
    await configureGateway();
    const { attendee, form } = await setup();
    await getDb().execute(sql`
      CREATE TRIGGER fail_sms_message_insert
      BEFORE INSERT ON sms_messages
      BEGIN
        SELECT RAISE(ABORT, 'sms_messages write failed');
      END
    `);
    using fetchStub = stubFetch(new Response('{"id":"msg-9"}'));
    try {
      await expect(
        adminFormPost("/admin/sms", {
          ...form,
          message: "Hello Jane",
        }),
      ).rejects.toThrow("sms_messages write failed");
    } finally {
      await getDb().execute(sql`DROP TRIGGER fail_sms_message_insert`);
    }

    expect(fetchStub.calls).toHaveLength(1);
    const log = await getAttendeeActivityLog(attendee.id);
    expect(log.some((e) => e.message.includes("could not be queued"))).toBe(
      false,
    );
  });

  it("POST refuses to send when the gateway is unconfigured", async () => {
    // The page offers no compose form without a gateway, so this send is one
    // no browser could have made. The story owns what that page shows.
    const { attendee, form } = await setup();
    await adminFormPost("/admin/sms", { ...form, message: "Hi" });
    await expectNothingSent(attendee.id);
  });

  it("POST refuses when the attendee has no phone number", async () => {
    await configureGateway();
    const { attendee, form } = await setup("");
    await adminFormPost("/admin/sms", { ...form, message: "Hi" });
    await expectNothingSent(attendee.id);
  });

  it("POST 404s for an unknown attendee", async () => {
    const { response } = await adminFormPost("/admin/sms", {
      attendee: "999",
      listing: "1",
      message: "Hi",
    });
    expect(response.status).toBe(404);
  });

  it("POST rejects malformed target ids before sending", async () => {
    await configureGateway();
    using fetchStub = stubFetch(new Response('{"id":"msg-9"}'));
    const { response } = await adminFormPost("/admin/sms", {
      attendee: "1",
      listing: "1x",
      message: "Hi",
    });
    expect(response.status).toBe(302);
    expect(fetchStub.calls).toHaveLength(0);
  });
});
