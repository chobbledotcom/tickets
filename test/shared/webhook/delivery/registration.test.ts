/**
 * Which webhook endpoints a finished booking reaches, and what the site records
 * about it.
 */

import { assert, assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  logAndNotifyRegistration,
  sendRegistrationWebhooks,
} from "#shared/webhook/delivery.ts";
import type { WebhookPayload } from "#shared/webhook.ts";
import {
  flushAsync,
  listingFromDb,
  spyFirstArgs,
  stubWebhookFetch,
} from "#test/shared/webhook/helpers.ts";
import {
  activityMessages,
  getAllActivityLog,
} from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { configureTestEmail } from "#test-utils/email.ts";
import {
  makeTestAttendee,
  makeTestEntry,
  makeTestListing,
} from "#test-utils/factories.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describeWithEnv("sendRegistrationWebhooks", { db: true }, () => {
  const fetchSpy = stubWebhookFetch();

  test("sends to all unique webhook URLs", async () => {
    const entries = [
      makeTestEntry({ id: 1, webhookUrl: "https://hook-a.com" }),
      makeTestEntry({ id: 2, webhookUrl: "https://hook-b.com" }),
    ];

    await sendRegistrationWebhooks(entries, "GBP", "public");

    expect(fetchSpy.calls.length).toBe(2);
    const urls = spyFirstArgs(fetchSpy.calls);
    assertArrayIncludes(urls, ["https://hook-a.com"]);
    assertArrayIncludes(urls, ["https://hook-b.com"]);
    expect(await activityMessages()).toEqual([]);
  });

  test("deduplicates identical webhook URLs", async () => {
    const entries = [
      makeTestEntry({ id: 1, webhookUrl: "https://same-hook.com" }),
      makeTestEntry({ id: 2, webhookUrl: "https://same-hook.com" }),
    ];

    await sendRegistrationWebhooks(entries, "GBP", "public");

    expect(fetchSpy.calls.length).toBe(1);
  });

  test("skips entries with empty webhook URLs", async () => {
    const entries = [
      makeTestEntry({ id: 1, webhookUrl: "" }),
      makeTestEntry({ id: 2, webhookUrl: "https://hook.com" }),
    ];

    await sendRegistrationWebhooks(entries, "GBP", "public");

    expect(fetchSpy.calls.length).toBe(1);
    const [url] = fetchSpy.calls[0]!.args as [string, RequestInit];
    expect(url).toBe("https://hook.com");
  });

  test("does nothing when all webhook URLs are empty", async () => {
    await sendRegistrationWebhooks(
      [makeTestEntry({ webhookUrl: "" })],
      "GBP",
      "public",
    );

    expect(fetchSpy.calls.length).toBe(0);
  });

  test("loads package overrides for a package booking's webhook", async () => {
    // A package member (package_group_id > 0) drives the override load; with no
    // override row for the member, its unit_price falls back to the base price.
    const entries = [
      makeTestEntry(
        { id: 1, unitPrice: 900, webhookUrl: "https://hook.com" },
        { package_group_id: 5 },
      ),
    ];

    await sendRegistrationWebhooks(entries, "GBP", "public");

    expect(fetchSpy.calls.length).toBe(1);
    expect(fetchSpy.firstBody().tickets[0]!.unit_price).toBe(900);
  });

  test("reports how the booking was made", async () => {
    const entries = [makeTestEntry({ id: 1, webhookUrl: "https://hook.com" })];

    await sendRegistrationWebhooks(entries, "GBP", "admin");

    expect(fetchSpy.firstBody().source).toBe("admin");
  });

  test("accepts 16 distinct webhook URLs", async () => {
    const entries = Array.from({ length: 16 }, (_, index) =>
      makeTestEntry({ id: index + 1, webhookUrl: `https://hook-${index}.com` }),
    );

    await sendRegistrationWebhooks(entries, "GBP", "public");

    expect(fetchSpy.calls.length).toBe(16);
  });

  test("refuses 17 distinct webhook URLs before fetching", async () => {
    const entries = Array.from({ length: 17 }, (_, index) =>
      makeTestEntry({ id: index + 1, webhookUrl: `https://hook-${index}.com` }),
    );

    const result = await sendRegistrationWebhooks(entries, "GBP", "public");

    expect(result).toEqual({ failed: true });
    expect(fetchSpy.calls.length).toBe(0);
    expect(await activityMessages()).toEqual([]);
  });

  test("records one value-free activity for all failed deliveries", async () => {
    const sentinels = {
      attendee: "PRIVATE-ATTENDEE-VALUE",
      body: "PRIVATE-BODY-VALUE",
      provider: "PRIVATE-PROVIDER-VALUE",
      url: "private-url-value",
    };
    const entries = [
      makeTestEntry(
        { id: 1, webhookUrl: `https://${sentinels.url}-a.com` },
        { name: sentinels.attendee, special_instructions: sentinels.body },
      ),
      makeTestEntry({
        id: 2,
        webhookUrl: `https://${sentinels.url}-${sentinels.provider}.com`,
      }),
    ];
    fetchSpy.reply(() => new Response("refused", { status: 503 }));

    await withRequestContext(() =>
      logAndNotifyRegistration(entries, { source: "public" }),
    );

    const messages = await activityMessages();
    expect(
      messages.filter(
        (message) => message === "Registration notification delivery failed.",
      ),
    ).toHaveLength(1);
    for (const value of Object.values(sentinels)) {
      assert(!messages.join("\n").includes(value));
    }
  });

  for (const count of [1, 2, 16]) {
    test(`records exactly one failure activity for ${count} refused webhook sends`, async () => {
      fetchSpy.reply(() => new Response("refused", { status: 503 }));
      const entries = Array.from({ length: count }, (_, index) =>
        makeTestEntry({
          id: index + 1,
          webhookUrl: `https://failed-hook-${index}.com`,
        }),
      );

      await withRequestContext(() =>
        logAndNotifyRegistration(entries, { source: "public" }),
      );

      expect(
        (await activityMessages()).filter(
          (message) => message === "Registration notification delivery failed.",
        ),
      ).toHaveLength(1);
    });
  }
});

describeWithEnv("logAndNotifyRegistration", { db: true }, () => {
  const fetchSpy = stubWebhookFetch();

  test("sends webhook when listing has webhook_url", async () => {
    const dbListing = await createTestListing({
      webhookUrl: "https://example.com/hook",
    });
    const listing = makeTestListing(
      listingFromDb(dbListing, "https://example.com/hook"),
    );

    await logAndNotifyRegistration(
      [{ attendee: makeTestAttendee(), listing }],
      {
        source: "public",
      },
    );
    await flushAsync();

    expect(fetchSpy.calls.length).toBe(1);
    const [url, options] = fetchSpy.calls[0]!.args as [string, RequestInit];
    expect(url).toBe("https://example.com/hook");
    const body = JSON.parse(options.body as string) as WebhookPayload;
    expect(body.notification_type).toBe("registration.completed");
    expect(body.name).toBe("Jane Doe");
    expect(
      (await activityMessages()).filter(
        (message) => message === "Registration notification delivery failed.",
      ),
    ).toHaveLength(0);
  });

  test("does not send webhook when listing has no webhook_url", async () => {
    const dbListing = await createTestListing();
    const listing = makeTestListing(listingFromDb(dbListing, ""));

    await logAndNotifyRegistration(
      [{ attendee: makeTestAttendee(), listing }],
      {
        source: "public",
      },
    );
    await flushAsync();

    expect(fetchSpy.calls.length).toBe(0);
  });

  test("records the attendee id on the registration activity log", async () => {
    const dbListing = await createTestListing();
    const listing = makeTestListing(listingFromDb(dbListing, ""));

    await logAndNotifyRegistration(
      [{ attendee: makeTestAttendee({ id: 7 }), listing }],
      { source: "public" },
    );

    const entry = (await getAllActivityLog()).find((e) =>
      e.message.startsWith("Customer registered for"),
    );
    expect(entry?.attendeeId).toBe(7);
    expect(entry?.listingId).toBe(listing.id);
  });
});

describeWithEnv("logAndNotifyRegistration", { db: true }, () => {
  const fetchSpy = stubWebhookFetch();

  test("sends webhooks for multi-listing registration", async () => {
    const dbListingA = await createTestListing({
      webhookUrl: "https://hook.com",
    });
    const dbListingB = await createTestListing({
      webhookUrl: "https://hook.com",
    });
    const entries = [
      makeTestEntry(listingFromDb(dbListingA, "https://hook.com")),
      makeTestEntry(listingFromDb(dbListingB, "https://hook.com")),
    ];

    await logAndNotifyRegistration(entries, { source: "public" });
    await flushAsync();

    expect(fetchSpy.calls.length).toBe(1);
    const [, options] = fetchSpy.calls[0]!.args as [string, RequestInit];
    const body = JSON.parse(options.body as string) as WebhookPayload;
    expect(body.tickets).toHaveLength(2);
  });

  test("does not send webhook when no listings have webhook URLs", async () => {
    const dbListingA = await createTestListing();
    const dbListingB = await createTestListing();
    const entries = [
      makeTestEntry(listingFromDb(dbListingA, "")),
      makeTestEntry(listingFromDb(dbListingB, "")),
    ];

    await logAndNotifyRegistration(entries, { source: "public" });
    await flushAsync();

    expect(fetchSpy.calls.length).toBe(0);
  });

  test("still sends email when the webhook URL limit is exceeded", async () => {
    await configureTestEmail();
    const entries = Array.from({ length: 17 }, (_, index) =>
      makeTestEntry({
        id: index + 1,
        webhookUrl: `https://hook-${index}.com`,
      }),
    );

    await withRequestContext(() =>
      logAndNotifyRegistration(entries, { source: "public" }),
    );

    expect(fetchSpy.calls.length).toBe(1);
    const [url] = fetchSpy.calls[0]!.args as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(
      (await activityMessages()).filter(
        (message) => message === "Registration notification delivery failed.",
      ),
    ).toHaveLength(1);
  });
});
