import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import { execute } from "#db/client.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { setAttendeePhoneIndexIfEmpty } from "#features/sms/attendee-phone-index.ts";
import {
  getSmsMessageByProviderId,
  recordSmsMessage,
} from "#features/sms/db.ts";
import { encryptField } from "#features/sms/e2e.ts";
import { computePhoneIndex } from "#features/sms/phone-index.ts";
import { handleRequest } from "#routes";
import {
  getAllActivityLog,
  getAttendeeActivityLog,
} from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { createTestAttendeeWithPhone } from "#test-utils/db-helpers/attendees.ts";

const SECRET = "whsec-123";
const PASS = "gateway-pass";

const hmacHex = async (secret: string, message: string): Promise<string> => {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret) as BufferSource,
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return new Uint8Array(sig).toHex();
};

const currentTimestamp = (offsetSeconds = 0): string =>
  String(Math.floor(Date.now() / 1000) + offsetSeconds);

const postWebhook = async (
  body: unknown,
  opts: {
    sign?: boolean;
    rawBody?: string;
    signature?: string;
    timestamp?: string;
  } = {},
): Promise<Response> => {
  const raw = opts.rawBody ?? JSON.stringify(body);
  const ts = opts.timestamp ?? currentTimestamp();
  // Force the next request to re-read settings written directly in the test.
  settings.invalidateCache();
  const headers = new Headers({ "content-type": "application/json" });
  if (opts.sign !== false) {
    headers.set(
      "x-signature",
      opts.signature ?? (await hmacHex(SECRET, raw + ts)),
    );
    if (opts.timestamp !== "") headers.set("x-timestamp", ts);
  }
  return handleRequest(
    new Request("http://localhost/sms/webhook", {
      body: raw,
      headers,
      method: "POST",
    }),
  );
};

const configure = () => settings.update.smsGatewayWebhookSecret(SECRET);

const retryAfterLogFailure = async (body: unknown) => {
  await withDbFault(
    sql`CREATE TRIGGER refuse_sms_log BEFORE INSERT ON activity_log
      BEGIN SELECT RAISE(ABORT, 'SMS not saved'); END`,
    "refuse_sms_log",
    () => expect(postWebhook(body)).rejects.toThrow("SMS not saved"),
  );
  const reports = await Promise.all([postWebhook(body), postWebhook(body)]);
  expect(reports.map((response) => response.status)).toEqual([200, 200]);
  expect((await postWebhook(body)).status).toBe(200);
};

describeWithEnv("api > sms webhook", { db: true }, () => {
  it("404 when the webhook secret is not configured", async () => {
    const res = await postWebhook({ event: "sms:received", payload: {} });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not configured" });
  });

  type HeaderCase = readonly [
    string,
    () => NonNullable<Parameters<typeof postWebhook>[1]>,
  ];

  // Each case builds its headers when it runs, so the clock cannot drift a
  // boundary case across the tolerance.
  const validHeaders: readonly HeaderCase[] = [
    ["a current timestamp", () => ({})],
    // The gateway signs the timestamp text as it sent it.
    [
      "a timestamp with leading zeros",
      () => ({
        timestamp: `00${currentTimestamp()}`,
      }),
    ],
  ];
  for (const [name, opts] of validHeaders) {
    it(`a valid signature with ${name} succeeds`, async () => {
      await configure();
      const res = await postWebhook(
        { event: "sms:received", payload: {} },
        opts(),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    });
  }

  const invalidHeaders: readonly HeaderCase[] = [
    ["no signature headers", () => ({ sign: false })],
    ["a missing timestamp", () => ({ timestamp: "" })],
    ["a malformed timestamp", () => ({ timestamp: "not-a-unix-second" })],
    [
      "an unsafe integer timestamp",
      () => ({
        timestamp: "999999999999999999999",
      }),
    ],
    ["a zero timestamp", () => ({ timestamp: "0" })],
    [
      "a timestamp older than tolerance",
      () => ({
        timestamp: currentTimestamp(-301),
      }),
    ],
    [
      "a timestamp too far in the future",
      () => ({
        timestamp: currentTimestamp(302),
      }),
    ],
    ["an empty signature", () => ({ signature: "" })],
    [
      "a signature that does not match",
      () => ({
        signature: "0".repeat(64),
      }),
    ],
  ];
  for (const [name, opts] of invalidHeaders) {
    it(`401 without an error log on ${name}`, async () => {
      await configure();
      using errorSpy = spy(console, "error");
      const res = await postWebhook(
        { event: "sms:received", payload: {} },
        opts(),
      );
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Invalid signature" });
      expect(errorSpy.calls).toHaveLength(0);
    });
  }

  it("timestamp at the future tolerance boundary succeeds", async () => {
    await configure();
    using _clock = new FakeTime(Date.now());
    const ts = String(Math.floor(Date.now() / 1000) + 300);
    const res = await postWebhook(
      { event: "sms:sent", payload: {} },
      { timestamp: ts },
    );
    expect(res.status).toBe(200);
  });

  it("400 on invalid JSON", async () => {
    await configure();
    const res = await postWebhook(null, { rawBody: "not json" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
  });

  it("400 on a payload missing the event", async () => {
    await configure();
    const res = await postWebhook({ payload: {} });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid payload" });
  });

  it("cleanup preserves a provider-message row within retention and prunes an expired one", async () => {
    await configure();
    const attendee = await createTestAttendeeWithPhone();
    await recordSmsMessage({
      attendeeId: attendee.id,
      listingId: 1,
      providerId: "msg-fresh",
    });
    await recordSmsMessage({
      attendeeId: attendee.id,
      listingId: 1,
      providerId: "msg-stale",
    });
    await execute(
      sql`UPDATE sms_messages SET created = datetime('now', '-1 day') WHERE provider_id = ${"msg-fresh"}`,
    );
    await execute(
      sql`UPDATE sms_messages SET created = datetime('now', '-31 days') WHERE provider_id = ${"msg-stale"}`,
    );

    await postWebhook({ event: "sms:sent", payload: {} });

    expect((await getSmsMessageByProviderId("msg-fresh"))?.attendee_id).toBe(
      attendee.id,
    );
    expect(await getSmsMessageByProviderId("msg-stale")).toBeNull();
  });

  it("delivered logs against the attendee and clears the row", async () => {
    await configure();
    const attendee = await createTestAttendeeWithPhone();
    await recordSmsMessage({
      attendeeId: attendee.id,
      listingId: 1,
      providerId: "msg-1",
    });

    const res = await postWebhook({
      event: "sms:delivered",
      payload: { messageId: "msg-1" },
    });
    expect(res.status).toBe(200);
    expect(await getSmsMessageByProviderId("msg-1")).toBeNull();
    const log = await getAttendeeActivityLog(attendee.id);
    expect(log.some((e) => e.message.includes("delivered"))).toBe(true);
  });

  it("failed logs the reason against the attendee", async () => {
    await configure();
    const attendee = await createTestAttendeeWithPhone();
    await recordSmsMessage({
      attendeeId: attendee.id,
      listingId: 1,
      providerId: "msg-2",
    });

    await postWebhook({
      event: "sms:failed",
      payload: { messageId: "msg-2", reason: "no signal" },
    });
    const log = await getAttendeeActivityLog(attendee.id);
    expect(log.some((e) => e.message.includes("failed: no signal"))).toBe(true);
  });

  it("delivered falls back to the `id` field when messageId is absent", async () => {
    await configure();
    const attendee = await createTestAttendeeWithPhone();
    await recordSmsMessage({
      attendeeId: attendee.id,
      listingId: 1,
      providerId: "msg-3",
    });

    await postWebhook({ event: "sms:delivered", payload: { id: "msg-3" } });
    expect(await getSmsMessageByProviderId("msg-3")).toBeNull();
  });

  it("ignores non-string payload fields", async () => {
    await configure();
    await settings.update.smsGatewayPassphrase(PASS);
    const res = await postWebhook({
      event: "sms:received",
      payload: { message: 123, sender: 456 },
    });
    expect(res.status).toBe(200);
    const all = await getAllActivityLog();
    expect(all.some((e) => e.message === "SMS received: ")).toBe(true);
  });

  it("failed for an unknown id is a no-op; a missing reason defaults", async () => {
    await configure();
    expect(
      (
        await postWebhook({
          event: "sms:failed",
          payload: { messageId: "ghost" },
        })
      ).status,
    ).toBe(200);

    const attendee = await createTestAttendeeWithPhone();
    await recordSmsMessage({
      attendeeId: attendee.id,
      listingId: 1,
      providerId: "msg-4",
    });
    await postWebhook({ event: "sms:failed", payload: { messageId: "msg-4" } });

    const log = await getAttendeeActivityLog(attendee.id);
    expect(log.some((e) => e.message.includes("failed: unknown"))).toBe(true);
  });

  it("status events for unknown ids are a no-op", async () => {
    await configure();
    const res = await postWebhook({
      event: "sms:delivered",
      payload: { messageId: "ghost" },
    });
    expect(res.status).toBe(200);
  });

  it("unknown events are accepted and ignored", async () => {
    await configure();
    const res = await postWebhook({ event: "sms:sent", payload: {} });
    expect(res.status).toBe(200);
  });

  it("received decrypts the reply and logs it against the attendee", async () => {
    await configure();
    await settings.update.smsGatewayPassphrase(PASS);
    const attendee = await createTestAttendeeWithPhone();
    await setAttendeePhoneIndexIfEmpty(
      attendee.id,
      await computePhoneIndex("+447700900123"),
    );

    await postWebhook({
      event: "sms:received",
      payload: {
        id: "inbound-1",
        message: await encryptField("see you there", PASS),
        sender: await encryptField("07700900123", PASS),
      },
    });

    const log = await getAttendeeActivityLog(attendee.id);
    expect(log.some((e) => e.message.includes("received: see you there"))).toBe(
      true,
    );
  });

  it("a failed log leaves an inbound id free for concurrent retries", async () => {
    await configure();
    await settings.update.smsGatewayPassphrase(PASS);

    const body = {
      event: "sms:received",
      payload: {
        id: "inbound-replay",
        message: "hi once",
        sender: "+440000000000",
      },
    };
    await retryAfterLogFailure(body);

    const all = await getAllActivityLog();
    expect(
      all.filter((e) => e.message.includes("received: hi once")).length,
    ).toBe(1);
  });

  it("concurrent delivery retries after a failed log record one result", async () => {
    await configure();
    const attendee = await createTestAttendeeWithPhone();
    await recordSmsMessage({
      attendeeId: attendee.id,
      listingId: 1,
      providerId: "msg-replay",
    });
    const body = {
      event: "sms:delivered",
      payload: { messageId: "msg-replay" },
    };

    await retryAfterLogFailure(body);
    expect(await getSmsMessageByProviderId("msg-replay")).toBeNull();

    const log = await getAttendeeActivityLog(attendee.id);
    expect(log.filter((e) => e.message.includes("SMS delivered")).length).toBe(
      1,
    );
  });

  it("received with plaintext, unmatched sender logs unattributed", async () => {
    await configure();
    await settings.update.smsGatewayPassphrase(PASS);

    await postWebhook({
      event: "sms:received",
      payload: { message: "hi", sender: "+440000000000" },
    });

    const all = await getAllActivityLog();
    expect(all.some((e) => e.message.includes("received: hi"))).toBe(true);
  });
});
