/**
 * Technical contracts for the SMS routes, beside the story
 * `@story:attendees.sending-somebody-a-text`.
 *
 * The story owns the organiser's journey: the queue count, the warnings that
 * replace the compose form, sending a text and being told, the history, and
 * the refusals a real send can reach.
 *
 * These tests cover malformed targets, oversized messages, and the gateway id
 * that links an inbound reply to its recipient. They distinguish a refusal
 * from a lost answer and from a local failure after acceptance.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { countRows } from "#db/client.ts";
import { getContactRecord, hashPhone } from "#db/contact-preferences.ts";
import { settings } from "#db/settings.ts";
import { getSmsMessageByProviderId } from "#db/sms-messages.ts";
import { sql, sqlName } from "#db/sql.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import {
  expectFormError,
  followRedirectWithFlash,
  parseFlashCookie,
} from "#test-utils/assertions/redirect.ts";
import { expectSeeOther } from "#test-utils/assertions.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

const PHONE = "+447700900123";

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

const expectDraft = async (
  { cookie, response }: { cookie: string; response: Response },
  message: string,
) => {
  const page = await followRedirectWithFlash(response, inProcess, cookie);
  const root = pageRoot(await page.text());
  expect(root.querySelector('textarea[name="message"]')?.textContent).toBe(
    message,
  );
};

const expectRecipientDraft = (
  root: ReturnType<typeof pageRoot>,
  message: string,
  attendee: string,
): void => {
  expect(root.querySelector('textarea[name="message"]')?.textContent).toBe(
    message,
  );
  expect(
    root.querySelector('input[name="attendee"]')?.getAttribute("value"),
  ).toBe(attendee);
};

const gatewaySecret = "gateway-secret";
const refused = "The SMS gateway refused the text.";
const doNotResend = "Do not send it again. Check the phone app.";
const unconfirmed = `We cannot tell if the SMS gateway accepted the text. ${doNotResend}`;
const timeout = `The SMS gateway took too long to reply. ${unconfirmed}`;
const accepted = `The SMS gateway accepted the text. We could not save all the details. ${doNotResend}`;

const expectSafeWarning = async (
  { cookie, response }: { cookie: string; response: Response },
  explanation: string,
) => {
  const location = expectSeeOther(response, /^\/admin\/sms\?flash=[^&#]+$/);
  const flash = parseFlashCookie(response);
  expect(flash).toEqual({ error: explanation });
  const page = await followRedirectWithFlash(response, inProcess, cookie);
  expect(page.status).toBe(200);
  expect(page.headers.get("cache-control")).toContain("no-store");
  const html = await page.text();
  const root = pageRoot(html);
  expect(root.querySelector('.error[role="alert"]')?.textContent.trim()).toBe(
    explanation,
  );
  expect(root.querySelector('form[action="/admin/sms"]')).toBeNull();
  expect(html).not.toContain("Hello Jane");
  expect(html).not.toContain(gatewaySecret);
  expect(html).not.toContain(PHONE);

  const refreshed = await adminGet(location);
  expect(refreshed.status).toBe(200);
  expect(await refreshed.text()).not.toContain(doNotResend);
};

const failSmsWrite = <T>(table: string, send: () => Promise<T>) =>
  withDbFault(
    sql`CREATE TRIGGER fail_sms_write BEFORE INSERT ON ${sqlName(table)}
      BEGIN SELECT RAISE(ABORT, 'SMS write unavailable'); END`,
    "fail_sms_write",
    send,
  );

const smsHistory = async (attendeeId: number) =>
  (await getAttendeeActivityLog(attendeeId))
    .filter((entry) => entry.message.startsWith("SMS"))
    .map((entry) => entry.message);

const expectGatewayWarning = async (
  attendeeId: number,
  explanation: string,
) => {
  const history = await smsHistory(attendeeId);
  expect(history).toHaveLength(1);
  expect(history[0]).toContain(explanation);
  expect(history[0]).not.toContain(gatewaySecret);
  expect(await countRows("sms_messages")).toBe(0);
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

  it("POST records the gateway id for a 1000-character message", async () => {
    // The webhook that reports delivery or carries a reply knows only the
    // gateway's own id, so this row is the only way back to the person.
    await configureGateway();
    const { attendee, form } = await setup();
    using _fetch = stubFetch(new Response('{"id":"msg-9"}'));
    const sent = await adminFormPost("/admin/sms", {
      ...form,
      message: "x".repeat(1000),
    });
    await expectDraft(sent, "");

    const row = await getSmsMessageByProviderId("msg-9");
    expect(row).not.toBeNull();
    expect(row?.attendee_id).toBe(attendee.id);
  });

  for (const [reply, status, explanation] of [
    [new Response(gatewaySecret, { status: 403 }), 502, refused],
    [
      Response.json(
        { error: "QueueLimitExceeded", message: gatewaySecret },
        { status: 503 },
      ),
      503,
      `${refused} The queue reached its limit.`,
    ],
  ] as const) {
    it(`keeps only the escaped draft on a ${status} refusal`, async () => {
      await configureGateway();
      const { attendee, form } = await setup();
      using gateway = stubFetch(reply);
      const message = "\n  Jane & Zoë\n</textarea><script>send()</script>  ";
      const { response } = await adminFormPost("/admin/sms", {
        ...form,
        message,
        password: gatewaySecret,
      });
      const html = await expectFormError(response, explanation, status);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(html).not.toContain(gatewaySecret);
      expectRecipientDraft(pageRoot(html), message, form.attendee);
      expect(gateway.calls).toHaveLength(1);
      await expectGatewayWarning(attendee.id, explanation);
    });
  }

  for (const [reason, reply, warning] of [
    ["a lost connection", new TypeError(gatewaySecret), unconfirmed],
    [
      "a server failure",
      new Response(gatewaySecret, { status: 500 }),
      unconfirmed,
    ],
    [
      "an unknown 503",
      new Response(gatewaySecret, { status: 503 }),
      unconfirmed,
    ],
    ["a torn answer", new Response(gatewaySecret), unconfirmed],
    ["a blank id", Response.json({ id: "  " }), unconfirmed],
    ["a timeout", new DOMException(gatewaySecret, "TimeoutError"), timeout],
  ] as const) {
    it(`warns against a second send after ${reason}`, async () => {
      await configureGateway();
      const { attendee, form } = await setup();
      using gateway = stubFetch(reply);
      const post = await adminFormPost("/admin/sms", {
        ...form,
        message: "Hello Jane",
        returnUrl: "/admin/sms?message=private",
      });
      await expectSafeWarning(post, warning);
      expect(gateway.calls).toHaveLength(1);
      await expectGatewayWarning(attendee.id, warning);
    });
  }

  for (const table of ["sms_messages", "activity_log", "contact_preferences"]) {
    it(`reports acceptance when the ${table} write fails`, async () => {
      await configureGateway();
      const { attendee, form } = await setup();
      using gateway = stubFetch(Response.json({ id: "msg-9" }));
      const post = await failSmsWrite(table, () =>
        adminFormPost("/admin/sms", { ...form, message: "Hello Jane" }),
      );
      await expectSafeWarning(post, accepted);
      expect(gateway.calls).toHaveLength(1);

      const row = await getSmsMessageByProviderId("msg-9");
      expect(row?.attendee_id).toBe(
        table === "sms_messages" ? undefined : attendee.id,
      );
      expect(await smsHistory(attendee.id)).toEqual(
        table === "activity_log" ? [] : ["SMS queued for Jane Doe: Hello Jane"],
      );
      const contact = await getContactRecord(
        await hashPhone(PHONE),
        await getTestPrivateKey(),
      );
      expect(contact.contactCount).toBe(
        table === "contact_preferences" ? 0 : 1,
      );
    });
  }

  it("keeps the gateway outcome when its activity entry fails", async () => {
    await configureGateway();
    const { form } = await setup();
    using gateway = stubFetch(new DOMException(gatewaySecret, "AbortError"));
    const post = await failSmsWrite("activity_log", () =>
      adminFormPost("/admin/sms", { ...form, message: "Hello Jane" }),
    );
    await expectSafeWarning(post, timeout);
    expect(gateway.calls).toHaveLength(1);
  });

  it("POST refuses to send when the gateway is unconfigured", async () => {
    // The page offers no compose form without a gateway, so this send is one
    // no browser could have made. The story owns what that page shows.
    const { attendee, form } = await setup();
    const { response } = await adminFormPost("/admin/sms", {
      ...form,
      message: "Hi",
    });
    await expectFormError(response, "SMS gateway is not configured", 503);
    await expectNothingSent(attendee.id);
  });

  it("POST refuses a malformed target before it contacts the gateway", async () => {
    await configureGateway();
    const { attendee, form } = await setup();
    using gateway = stubFetch(new Response('{"id":"msg-9"}'));
    const { response } = await adminFormPost("/admin/sms", {
      ...form,
      listing: `${form.listing}x`,
      message: "Hi",
    });
    await expectFormError(response, "Invalid SMS target");
    expect(gateway.calls).toHaveLength(0);
    await expectNothingSent(attendee.id);
  });

  for (const [reason, message, error] of [
    ["a blank message", "   ", "Message cannot be empty"],
    [
      "a 1001-character message",
      "x".repeat(1001),
      "Message must be 1000 characters or fewer",
    ],
  ] as const) {
    it(`POST returns to the recipient without a send for ${reason}`, async () => {
      await configureGateway();
      const { attendee, form } = await setup();
      using gateway = stubFetch(new Response('{"id":"msg-9"}'));
      const post = await adminFormPost("/admin/sms", { ...form, message });
      const html = await expectFormError(post.response, error);
      expectRecipientDraft(pageRoot(html), message, form.attendee);
      expect(gateway.calls).toHaveLength(0);
      await expectNothingSent(attendee.id);
    });
  }

  it("POST reports a missing phone number before it checks the message", async () => {
    await configureGateway();
    const { attendee, form } = await setup("");
    for (const message of ["Hi", "   "]) {
      const { response } = await adminFormPost("/admin/sms", {
        ...form,
        message,
      });
      await expectFormError(
        response,
        "Customer has no phone number on file",
        409,
      );
      await expectNothingSent(attendee.id);
    }
  });

  it("POST 404s for an unknown attendee even with a blank message", async () => {
    const { response } = await adminFormPost("/admin/sms", {
      attendee: "999",
      listing: "1",
      message: "   ",
    });
    expect(response.status).toBe(404);
  });

  it("POST reports unconfigured gateway before validating a blank message", async () => {
    const { attendee, form } = await setup("+447700900123");
    const { response } = await adminFormPost("/admin/sms", {
      ...form,
      message: "   ",
    });
    await expectFormError(response, "SMS gateway is not configured", 503);
    await expectNothingSent(attendee.id);
  });
});
