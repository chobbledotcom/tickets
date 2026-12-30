/** The queued delivery's identity and digest match, direct: the request
 * parser refuses an unnamed digest, and the keyed digest resolves only
 * against the door that saved it. The scan answer's routes stand on these
 * two, so their shapes are pinned here without a route around them. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { deriveDoorCacheKey } from "#crypto/hashing.ts";
import type { AttendeeWithBookings } from "#db/attendee-types.ts";
import { scopeAttendees } from "#features/scanner/answer.ts";
import {
  attendeeByTokenHash,
  parseScanBody,
  type QueuedDelivery,
  queuedDelivery,
} from "#features/scanner/delivery.ts";
import { hmacHex } from "#shared/sha256.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { withTestSession } from "#test-utils/session.ts";
import { groupDoor } from "./support.ts";

/** The digest one door's key makes of one token, the construction the
 * device runs. */
const doorDigest = (door: string, token: string): Promise<string> =>
  hmacHex(deriveDoorCacheKey(door), token);

/** What the door's own digest match answers for one token, digested under
 * `digestDoor`'s cache key. */
const resolveFor = async (
  door: Awaited<ReturnType<typeof groupDoor>>,
  token: string,
  digestDoor: string,
): Promise<AttendeeWithBookings | null> =>
  attendeeByTokenHash(
    await doorDigest(digestDoor, token),
    await withTestSession(() =>
      scopeAttendees({
        checkInEveryListing: false,
        listingIds: new Set(door.members.map((m) => m.id)),
      }),
    ),
    `group:${door.group.id}`,
  );

/** The refusal the parser answers: the 400 body the door reads. */
const refusalBody = async (
  refused: QueuedDelivery | Response | undefined,
): Promise<Record<string, unknown>> => {
  expect(refused instanceof Response).toBe(true);
  expect((refused as Response).status).toBe(400);
  return (await (refused as Response).json()) as Record<string, unknown>;
};

const parseDelivery = (body: Record<string, unknown>) =>
  queuedDelivery(parseScanBody(body));

describeWithEnv("the queued delivery's identity", { db: true }, () => {
  it("answers the id and digest pair the body names", () => {
    expect(
      parseDelivery({ operation_id: "op-1", token_hash: "digest-a" }),
    ).toEqual({ operationId: "op-1", tokenHash: "digest-a" });
  });

  it("carries the quantity pick the body names beside the pair", () => {
    expect(
      parseDelivery({
        operation_id: "op-1",
        quantity: 2,
        token_hash: "digest-a",
      }),
    ).toEqual({ operationId: "op-1", quantity: 2, tokenHash: "digest-a" });
    // No pick names no quantity: a one-place line admits without one.
    expect(
      parseDelivery({
        operation_id: "op-1",
        quantity: 0,
        token_hash: "digest-a",
      }),
    ).toEqual({ operationId: "op-1", tokenHash: "digest-a" });
  });

  it("answers undefined when the body names no digest", () => {
    expect(parseDelivery({})).toBe(undefined);
    expect(parseDelivery({ attendee_id: 7 })).toBe(undefined);
    expect(parseDelivery({ operation_id: "op-1", token_hash: 7 })).toBe(
      undefined,
    );
  });

  it("refuses a digest that names no operation", async () => {
    expect(
      await refusalBody(parseDelivery({ token_hash: "digest-a" })),
    ).toEqual({
      error: "Invalid operation",
    });
  });

  it("refuses an operation id that is not a plain short string", async () => {
    for (const id of ["", 7, "x".repeat(101)]) {
      expect(
        await refusalBody(parseDelivery({ operation_id: id, token_hash: "d" })),
      ).toEqual({ error: "Invalid operation" });
    }
  });

  it("refuses an id beside a raw token or a picked attendee id", async () => {
    for (const body of [
      { operation_id: "op-1", token: "raw-token" },
      { attendee_id: 7, operation_id: "op-1" },
    ]) {
      expect(await refusalBody(parseDelivery(body))).toEqual({
        error: "Invalid operation",
      });
    }
  });
});

describeWithEnv("the keyed digest match", { db: true }, () => {
  it("resolves the attendee the digest belongs to", async () => {
    const door = await groupDoor(1);
    const attendee = await bookTestAttendee(
      [door.members[0]!.id],
      "Pia",
      "pia@example.com",
    );
    const resolved = await resolveFor(
      door,
      attendee.ticket_token,
      `group:${door.group.id}`,
    );
    expect(resolved?.id).toBe(attendee.id);
  });

  it("answers null for a digest nothing on the door holds", async () => {
    const door = await groupDoor(1);
    expect(
      await resolveFor(door, "no-token-holds-this", `group:${door.group.id}`),
    ).toBeNull();
  });

  it("never resolves a digest keyed for another door", async () => {
    // The same token digests differently under each door's key, so a
    // digest keyed for another door opens nothing here.
    const door = await groupDoor(1);
    const attendee = await bookTestAttendee(
      [door.members[0]!.id],
      "Ada",
      "ada@example.com",
    );
    expect(
      await resolveFor(door, attendee.ticket_token, "group:999999"),
    ).toBeNull();
  });

  it("fails loudly when the matched line's attendee is gone", async () => {
    // The digest matched a line the door read moments ago. If the person
    // behind that line is gone, the read and the roster disagree — a
    // broken invariant, so the match throws instead of guessing.
    const door = await groupDoor(1);
    const attendee = await bookTestAttendee(
      [door.members[0]!.id],
      "Nora",
      "nora@example.com",
    );
    const candidates = await withTestSession(() =>
      scopeAttendees({
        checkInEveryListing: false,
        listingIds: new Set(door.members.map((m) => m.id)),
      }),
    );
    const linesWithoutTheirPerson = candidates.map((candidate) => ({
      ...candidate,
      id: 987654321,
    }));

    await expect(
      attendeeByTokenHash(
        await doorDigest(`group:${door.group.id}`, attendee.ticket_token),
        linesWithoutTheirPerson,
        `group:${door.group.id}`,
      ),
    ).rejects.toThrow("Missing attendee for a matched ticket digest");
  });
});
