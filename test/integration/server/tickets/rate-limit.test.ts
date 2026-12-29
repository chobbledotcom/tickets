/**
 * Tests for the 404 rate limit on the token URLs /t/:tokens and /t/:token/svg
 *
 * Sits beside the story `@story:attendees.the-ticket-a-customer-holds`: the
 * story owns the ticket a holder opens, and these own the guard that stops
 * somebody guessing at codes — how many distinct misses lock an address out,
 * what does not count towards that, and that the QR image is guarded too. A
 * lockout is about counting attempts over time, which no single journey can
 * show.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { clearTokenAttempts } from "#features/tickets/token-attempts.ts";
import { MAX_TOKEN_404S } from "#shared/limits.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { configureAppleWallet } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeWithToken } from "#test-utils/db-helpers/attendees.ts";

/** Ask for one path and insist it answers `status`. */
const expectStatus = async (path: string, status: number): Promise<void> => {
  const response = await awaitTestRequest(path);
  expect(response.status).toBe(status);
};

/** Ask for `count` paths built by `pathFor`, and insist each answers `status`.
 *  A run of requests is what moves the miss count the guard keeps. */
const expectEachStatus = async (
  pathFor: (index: number) => string,
  count: number,
  status: number,
): Promise<void> => {
  for (let index = 0; index < count; index++) {
    await expectStatus(pathFor(index), status);
  }
};

describeWithEnv("ticket view rate limit", { db: true }, () => {
  // Tests use "direct" as the fallback IP, so each case starts from a clean
  // count rather than inheriting the one before it.
  const startClean = () => clearTokenAttempts("direct");

  // Any URL that records a miss counts towards the same lockout, so each case
  // guesses distinct codes on its own kind of request.
  for (const [what, pathFor, missStatus, lockedPath] of [
    [
      "locks out after MAX_TOKEN_404S distinct misses",
      (index: number) => `/t/bad-token-${index}`,
      404,
      "/t/any-token",
    ],
    [
      "counts misses on the QR image towards the same lockout",
      (index: number) => `/t/bad-svg-${index}/svg`,
      404,
      "/t/some-token/svg",
    ],
    [
      "locks out after MAX_TOKEN_404S distinct misses on the payment success page",
      (index: number) => `/payment/success?tokens=bad-pay-${index}`,
      400,
      "/payment/success?tokens=any-token",
    ],
    [
      "locks out after MAX_TOKEN_404S distinct misses on the reserved page",
      (index: number) => `/ticket/reserved?tokens=bad-res-${index}`,
      200,
      "/ticket/reserved?tokens=any-token",
    ],
  ] as const) {
    it(what, async () => {
      await startClean();

      await expectEachStatus(pathFor, MAX_TOKEN_404S, missStatus);

      await expectStatus(lockedPath, 429);
    });
  }

  it("locks out after MAX_TOKEN_404S distinct misses on the wallet pass service", async () => {
    await configureAppleWallet();
    await startClean();

    await expectEachStatus(
      (index) => `/v1/passes/pass.com.test.tickets/missing-pass-${index}`,
      MAX_TOKEN_404S,
      404,
    );
    await expectStatus("/v1/passes/pass.com.test.tickets/one-more", 429);
  });

  it("shares the token lockout with the query-string pages", async () => {
    await startClean();

    await expectEachStatus(
      (index) => `/t/bad-shared-${index}`,
      MAX_TOKEN_404S,
      404,
    );

    await expectStatus("/payment/success?tokens=any-token", 429);
    await expectStatus("/ticket/reserved?tokens=any-token", 429);
  });

  it("never locks out on repeated tries of one wrong code", async () => {
    // Somebody following a stale link hits the same wrong code over and over;
    // only DISTINCT codes look like guessing.
    await startClean();

    await expectEachStatus(
      () => "/t/same-invalid-token",
      MAX_TOKEN_404S * 3,
      404,
    );

    await expectStatus("/t/other-invalid", 404);
  });

  it("refuses more than MAX_TOKEN_404S distinct tokens in one request", async () => {
    await startClean();
    const batch = Array.from(
      { length: MAX_TOKEN_404S + 1 },
      (_, index) => `bad-batch-${index}`,
    ).join("+");

    for (const path of [
      `/t/${batch}`,
      `/payment/success?tokens=${encodeURIComponent(batch)}`,
      `/ticket/reserved?tokens=${encodeURIComponent(batch)}`,
    ]) {
      await expectStatus(path, 429);
    }

    // The refused batches did not look up tokens, so the IP is not locked.
    await expectStatus("/t/after-batch", 404);
  });

  it("counts wrong tokens beside a valid token toward the lockout", async () => {
    const { token } = await createTestAttendeeWithToken("Sam", "sam@test.com");

    for (const pathFor of [
      (index: number) => `/t/${token}+bad-beside-${index}`,
      (index: number) =>
        `/payment/success?tokens=${encodeURIComponent(`${token}+bad-query-${index}`)}`,
    ]) {
      await startClean();
      await expectEachStatus(pathFor, MAX_TOKEN_404S, 200);
      await expectStatus("/t/after-mixed", 429);
    }
  });

  it("never counts a ticket that was found", async () => {
    await startClean();
    const { token } = await createTestAttendeeWithToken("Hal", "hal@test.com");

    await expectEachStatus(() => `/t/${token}`, MAX_TOKEN_404S * 2, 200);

    await expectStatus(`/t/${token}`, 200);
  });

  it("clears earlier misses when either query-string page finds a ticket", async () => {
    await startClean();
    const { token } = await createTestAttendeeWithToken(
      "Quin",
      "quin@test.com",
    );

    for (const [pathFor, missStatus, hitPath] of [
      [
        (index: number) => `/ticket/reserved?tokens=bad-res-${index}`,
        200,
        `/ticket/reserved?tokens=${token}`,
      ],
      [
        (index: number) => `/payment/success?tokens=bad-pay-${index}`,
        400,
        `/payment/success?tokens=${token}`,
      ],
    ] as const) {
      await expectEachStatus(pathFor, MAX_TOKEN_404S - 1, missStatus);
      await expectStatus(hitPath, 200);
    }

    await expectEachStatus(
      (index) => `/ticket/reserved?tokens=after-${index}`,
      MAX_TOKEN_404S - 1,
      200,
    );
    await expectStatus("/ticket/reserved?tokens=probe", 200);
  });

  it("clears earlier misses once a ticket is found", async () => {
    // Mistyping a code a few times and then getting it right is a person with
    // a ticket, so the count starts again rather than staying one miss from a
    // lockout for the rest of the window.
    await startClean();
    const { token } = await createTestAttendeeWithToken("Ivy", "ivy@test.com");

    await expectEachStatus(
      (index) => `/t/fatfinger-${index}`,
      MAX_TOKEN_404S - 1,
      404,
    );

    await expectStatus(`/t/${token}`, 200);

    await expectEachStatus(
      (index) => `/t/after-reset-${index}`,
      MAX_TOKEN_404S - 1,
      404,
    );

    await expectStatus("/t/probe", 404);
  });
});
