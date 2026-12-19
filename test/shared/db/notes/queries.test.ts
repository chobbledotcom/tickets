import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { execute, queryOne } from "#db/client.ts";
import {
  attendeeNotesPart,
  createOwnerNote,
  createSystemNote,
  deleteNotes,
  getNote,
  getNoteRows,
  getNotesFor,
  listingNotesPart,
  noteDeleteStatement,
} from "#db/notes/queries.ts";
import { openNotes } from "#db/notes/sealing.ts";
import { attendeeNotes, groupNotesByTargetId } from "#db/notes/target.ts";
import type { SystemNoteRow } from "#db/notes/types.ts";
import { sql } from "#db/sql.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createListingPair } from "#test-utils/db-helpers/listing-pair.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { runAndCountRoundTrips } from "#test-utils/query-log.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

/** Create a listing + attendee and return the attendee id. */
const makeAttendee = async (name = "Note Target"): Promise<number> => {
  const listing = await createTestListing({
    maxAttendees: 50,
    thankYouUrl: "https://example.com",
  });
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    name,
    `${name.replace(/\s+/g, ".").toLowerCase()}@example.com`,
  );
  return attendee.id;
};

const rawNote = (attendeeId: number): Promise<{ note: string } | null> =>
  queryOne<{ note: string }>(
    sql`SELECT note FROM system_notes WHERE entity_type = 'attendee' AND entity_id = ${attendeeId} ORDER BY id`,
  );

/** Two attendees, each holding one system note. */
const makeNotePair = async (
  firstSpec: { name: string; text: string },
  secondSpec: { name: string; text: string },
): Promise<{ first: number; second: number }> => {
  const first = await makeAttendee(firstSpec.name);
  const second = await makeAttendee(secondSpec.name);
  await createSystemNote(attendeeNotes(first), firstSpec.text);
  await createSystemNote(attendeeNotes(second), secondSpec.text);
  return { first, second };
};

/** The same pair with the stored row each note wrote, for a test that picks
 *  one note by id. */
const makeNoteRowPair = async (
  firstSpec: { name: string; text: string },
  secondSpec: { name: string; text: string },
): Promise<{
  first: number;
  firstRow: SystemNoteRow;
  second: number;
  secondRow: SystemNoteRow;
}> => {
  const { first, second } = await makeNotePair(firstSpec, secondSpec);
  const [firstRow] = await getNoteRows("attendee", [first]);
  const [secondRow] = await getNoteRows("attendee", [second]);
  return { first, firstRow: firstRow!, second, secondRow: secondRow! };
};

describeWithEnv("db > notes", { db: true }, () => {
  it("loads notes scoped to one listing's attendees only", async () => {
    const [listing, other] = await createListingPair({ maxAttendees: 50 });
    const mine = await createTestAttendee(
      listing.id,
      listing.slug,
      "Mine",
      "mine@example.com",
    );
    const theirs = await createTestAttendee(
      other.id,
      other.slug,
      "Theirs",
      "theirs@example.com",
    );
    await createSystemNote(attendeeNotes(mine.id), "Note on this listing");
    await createSystemNote(attendeeNotes(theirs.id), "Note on another listing");

    await createOwnerNote(attendeeNotes(mine.id), "Second note");
    const key = spy(getTestPrivateKey);
    const { systemNotes, noteNames } = await readTestPart(
      listingNotesPart(listing.id, key),
    );
    expect(systemNotes.map(({ entityId, note }) => [entityId, note])).toEqual([
      [mine.id, "Note on this listing"],
      [mine.id, "Second note"],
    ]);
    expect(noteNames).toEqual(new Map([[mine.id, "Mine"]]));
    expect(key.calls).toHaveLength(1);
  });

  it("skips the private key when no attendee has a note", async () => {
    const listing = await createTestListing({ maxAttendees: 50 });
    await createTestAttendee(
      listing.id,
      listing.slug,
      "NoNotes",
      "nonotes@example.com",
    );
    const key = spy(getTestPrivateKey);
    const notes = await readTestPart(listingNotesPart(listing.id, key));
    expect(notes).toEqual({ noteNames: new Map(), systemNotes: [] });
    expect(key.calls).toHaveLength(0);
  });

  it("stores and reads back a decrypted system note", async () => {
    const attendeeId = await makeAttendee();
    await createSystemNote(
      attendeeNotes(attendeeId),
      "Refunded: price changed",
    );

    const notes = await getNotesFor(
      attendeeNotes(attendeeId),
      await getTestPrivateKey(),
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      entityId: attendeeId,
      note: "Refunded: price changed",
      type: "system",
    });
  });

  it("stores and reads back a decrypted owner note", async () => {
    const attendeeId = await makeAttendee();
    await createOwnerNote(
      attendeeNotes(attendeeId),
      "Called to confirm dietary needs",
    );

    const notes = await getNotesFor(
      attendeeNotes(attendeeId),
      await getTestPrivateKey(),
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      note: "Called to confirm dietary needs",
      type: "owner",
    });
  });

  it("never stores note text in plaintext", async () => {
    const attendeeId = await makeAttendee();
    await createSystemNote(attendeeNotes(attendeeId), "system secret");
    // The symmetric encryption format is the enc:1: envelope, not the plaintext.
    const stored = await rawNote(attendeeId);
    expect(stored?.note.startsWith("enc:")).toBe(true);
    assert(!stored!.note.includes("system secret"));

    const ownerAttendee = await makeAttendee("Owner Target");
    await createOwnerNote(attendeeNotes(ownerAttendee), "owner secret");
    const ownerStored = await rawNote(ownerAttendee);
    // The owner hybrid-RSA envelope is hyb:1:, again never the plaintext.
    expect(ownerStored?.note.startsWith("hyb:")).toBe(true);
    assert(!ownerStored!.note.includes("owner secret"));
  });

  it("keeps only the first app-written note for one indexed name", async () => {
    const target = attendeeNotes(await makeAttendee());
    const name = {
      key: "one-confirmation",
      purpose: "refund_confirmation",
    } as const;
    await createSystemNote(target, "first", name);

    // A replayed named write is a no-op, so a resumed flow can re-run its
    // note step without a second copy landing.
    await createSystemNote(target, "duplicate", name);

    const notes = await getNotesFor(target, await getTestPrivateKey());
    expect(notes).toHaveLength(1);
    expect(notes[0]!.note).toBe("first");
  });

  it("refuses an app-written note whose indexed name is empty", async () => {
    const target = attendeeNotes(await makeAttendee());

    await expect(
      createSystemNote(target, "unreachable", {
        key: "",
        purpose: "refund_confirmation",
      }),
    ).rejects.toThrow("A named system note needs a key");
    expect(await getNoteRows("attendee", [target.id])).toEqual([]);
  });

  it("returns an attendee's notes oldest first", async () => {
    const attendeeId = await makeAttendee();
    await createSystemNote(attendeeNotes(attendeeId), "first");
    await createOwnerNote(attendeeNotes(attendeeId), "second");
    await createSystemNote(attendeeNotes(attendeeId), "third");

    const notes = await getNotesFor(
      attendeeNotes(attendeeId),
      await getTestPrivateKey(),
    );
    expect(notes.map((n) => n.note)).toEqual(["first", "second", "third"]);
  });

  it("groups notes for several attendees by attendee id", async () => {
    const a = await makeAttendee("Alice Notes");
    const b = await makeAttendee("Bob Notes");
    await createSystemNote(attendeeNotes(a), "a1");
    await createSystemNote(attendeeNotes(b), "b1");
    await createSystemNote(attendeeNotes(a), "a2");

    const notes = await openNotes(
      await getNoteRows("attendee", [a, b]),
      await getTestPrivateKey(),
    );
    const grouped = groupNotesByTargetId(notes);
    expect(grouped.get(a)?.map((n) => n.note)).toEqual(["a1", "a2"]);
    expect(grouped.get(b)?.map((n) => n.note)).toEqual(["b1"]);
  });

  it("getNoteRows returns nothing for an empty attendee list", async () => {
    expect(await getNoteRows("attendee", [])).toEqual([]);
  });

  it("derives the key only when attendees have notes", async () => {
    const withNotes = await makeAttendee("Has Notes");
    const withoutNotes = await makeAttendee("No Notes");
    await createSystemNote(attendeeNotes(withNotes), "hi");

    const lazyKey = spy(() => getTestPrivateKey());

    const none = await readTestPart(attendeeNotesPart([withoutNotes], lazyKey));
    expect(none).toEqual([]);
    expect(lazyKey.calls).toHaveLength(0);

    const some = await readTestPart(
      attendeeNotesPart([withNotes, withoutNotes], lazyKey),
    );
    expect(some.map((n) => n.note)).toEqual(["hi"]);
    expect(lazyKey.calls).toHaveLength(1);
  });

  it("getAttendeeNote loads one note scoped to its attendee", async () => {
    const owner = await makeAttendee("Scoped Owner");
    const other = await makeAttendee("Other Owner");
    await createSystemNote(attendeeNotes(owner), "scoped note");
    const [row] = await getNoteRows("attendee", [owner]);
    const pk = await getTestPrivateKey();

    const found = await getNote(attendeeNotes(owner), row!.id, pk);
    expect(found?.note).toBe("scoped note");

    // The same note id under a different attendee must not resolve.
    expect(await getNote(attendeeNotes(other), row!.id, pk)).toBeNull();
    // A missing id resolves to null too.
    expect(await getNote(attendeeNotes(owner), 9_999_999, pk)).toBeNull();
  });

  it("deleteAttendeeNote removes only the scoped note", async () => {
    const {
      first: owner,
      firstRow,
      second: other,
      secondRow,
    } = await makeNoteRowPair(
      { name: "Delete Owner", text: "delete me" },
      { name: "Keep Owner", text: "keep me" },
    );

    // A wrong attendee id must not delete another attendee's note.
    await deleteNotes(attendeeNotes(other), [firstRow.id]);
    expect(await getNoteRows("attendee", [owner])).toHaveLength(1);

    await deleteNotes(attendeeNotes(owner), [firstRow.id]);
    expect(await getNoteRows("attendee", [owner])).toEqual([]);
    // The other attendee's note is untouched.
    expect((await getNoteRows("attendee", [other]))[0]?.id).toBe(secondRow.id);
  });

  it("noteDeleteStatement clears only the chosen records' notes", async () => {
    const { first: keep, second: drop } = await makeNotePair(
      { name: "Keep Notes", text: "kept" },
      { name: "Drop Notes", text: "dropped" },
    );

    const statement = noteDeleteStatement(
      "attendee",
      sql`SELECT id FROM attendees WHERE id = ${drop}`,
    );
    await execute(statement);

    expect(await getNoteRows("attendee", [drop])).toEqual([]);
    expect(await getNoteRows("attendee", [keep])).toHaveLength(1);
  });

  it("does not keep a private note for a record that is already gone", async () => {
    const owner = await makeAttendee("Deleted Record");
    await execute(sql`DELETE FROM attendees WHERE id = ${owner}`);
    await createOwnerNote(attendeeNotes(owner), "This must not be stored");
    expect(await getNoteRows("attendee", [owner])).toEqual([]);
  });

  it("deletes nothing, and asks the database nothing, for an empty list", async () => {
    const owner = await makeAttendee("Nothing To Delete");
    await createSystemNote(attendeeNotes(owner), "kept");

    // Empty deletes must not cost a round trip.
    const { roundTrips } = await runAndCountRoundTrips(() =>
      deleteNotes(attendeeNotes(owner), []),
    );

    expect(roundTrips).toBe(0);
    expect(await getNoteRows("attendee", [owner])).toHaveLength(1);
  });
});
