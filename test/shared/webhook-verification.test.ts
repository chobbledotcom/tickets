import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { ErrorCode } from "#shared/logger.ts";
import { computeHmacSha256, hmacToHex } from "#shared/payment-crypto.ts";
import type { WebhookEvent } from "#shared/payments.ts";
import { providerWebhookVerifier } from "#shared/webhook-verification.ts";

const PAYLOAD = '{"data":{"object":{"id":"evt_1"}},"id":"evt_1","type":"paid"}';
const SECRET = "test-secret";

/** A sender that signs the body bytes alone with a hex digest. */
const verifierFor = (secret: string) =>
  providerWebhookVerifier({
    encoding: "hex",
    errorCode: ErrorCode.STRIPE_SIGNATURE,
    message: ({ bytes }) => bytes,
    mismatchDetail: ({ signature }, expected) =>
      `mismatch ${signature} ${expected}`,
    secret: () => secret,
    signature: ({ signature }) => signature,
    toleranceSeconds: null,
    unconfigured: { detail: "test secret", error: "No test secret" },
  });

const signatureOf = async (payload: string): Promise<string> =>
  hmacToHex(await computeHmacSha256(new TextEncoder().encode(payload), SECRET));

const verify = async (payload: string, signature?: string) =>
  await verifierFor(SECRET)(
    payload,
    signature ?? (await signatureOf(payload)),
    "https://example.com/payment/webhook",
    new TextEncoder().encode(payload),
  );

/** Run `body` and return the error lines it logged. */
const errorLines = async (body: () => Promise<unknown>): Promise<string[]> => {
  const errorSpy = spy(console, "error");
  try {
    await body();
    return errorSpy.calls.map((call) => String(call.args[0]));
  } finally {
    errorSpy.restore();
  }
};

describe("providerWebhookVerifier", () => {
  test("refuses a delivery when no secret is stored, under the config code", async () => {
    const lines = await errorLines(async () => {
      expect(
        await verifierFor("")(PAYLOAD, "sig", "", new Uint8Array()),
      ).toEqual({ error: "No test secret", valid: false });
    });
    expect(lines).toEqual(['[Error] E_CONFIG_MISSING detail="test secret"']);
  });

  test("refuses a payload whose signature did not match, with the scheme's line", async () => {
    const expected = await signatureOf(PAYLOAD);
    const lines = await errorLines(async () => {
      expect(await verify(PAYLOAD, "wrong")).toEqual({
        error: "Signature verification failed",
        valid: false,
      });
    });
    expect(lines).toEqual([
      `[Error] E_STRIPE_SIGNATURE detail="mismatch wrong ${expected}"`,
    ]);
  });

  test("does not read the body of a payload it refused", async () => {
    expect(await verify("not JSON at all", "wrong")).toEqual({
      error: "Signature verification failed",
      valid: false,
    });
  });

  test("reads a signed body as the event itself", async () => {
    expect(await verify(PAYLOAD)).toEqual({
      listing: {
        data: { object: { id: "evt_1" } },
        id: "evt_1",
        type: "paid",
      } satisfies WebhookEvent,
      valid: true,
    });
  });

  // Every reader of a WebhookEvent reads fields off it, so a signed body with
  // no fields to read is refused at the door rather than at the first reader.
  const unreadable = ["null", "123", '"text"', "true", "[]", "{not json"];
  test("refuses every signed body that is not a JSON object", async () => {
    const answers = await Promise.all(unreadable.map((body) => verify(body)));
    expect(answers).toEqual(
      unreadable.map(() => ({ error: "Invalid JSON payload", valid: false })),
    );
  });
});
