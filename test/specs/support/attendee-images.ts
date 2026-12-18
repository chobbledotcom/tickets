/**
 * Pictures the organiser uploaded, and the notes that name them. A note names
 * a picture with a reference like ![Poster](img#7). Wherever the site writes
 * that note out, the picture shows at its own address and the reference is
 * gone. The helpers here seed the note and remember the picture, so the steps
 * can hold each page region to its own copy of it.
 */

import { expect } from "@std/expect";
import { getNoteRows } from "#db/notes/queries.ts";
import { requireValue } from "#shared/required-value.ts";
import { emailFor } from "#test/specs/support/emails.ts";
import { showsPicture } from "#test/specs/support/picture-assertions.ts";
import {
  type NoteImage,
  type ReadAboutOneThing,
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { createAttendeeOn } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

/** The listing every note story books its person onto, so one note shows on
 * the person's page, the attendees list, and the listing's own panels. */
export const NOTE_LISTING = "Fayre";

/** The picture a story named, or a loud failure when none was seeded. */
const noteImage = (
  world: TicketsWorld,
): { alt: string; filename: string; id: number; noteText: string } =>
  requiredWorldValue(world.noteImage, "the picture a story named");

/** The picture, exactly as the site writes it: its own address in place of
 * the reference. */
export const pictureTag = (world: TicketsWorld): string => {
  const image = noteImage(world);
  return `<img src="/image/${encodeURI(image.filename)}" alt="${image.alt}">`;
};

/** The notes block on the person's page: every note, oldest first, right
 * above the tab strip. */
export const NOTES_BLOCK = "section.attendee-notes";
/** The expandable notes summary above the attendees list and the listing's
 * panels. */
export const NOTES_SUMMARY = "details.attendee-notes-summary";

/** The person's page top block: the status heading and the notes, above the
 * tab strip. */
export const BANNER_BLOCK = "div.page-block.attendee-banner";

/** How many times the page writes the picture out. The person's page holds
 * the note once, so its story holds the whole page to one copy. */
export const pictureCount = (html: string, world: TicketsWorld): number =>
  html.split(pictureTag(world)).length - 1;

/** The page region matched by one CSS selector, or a loud failure when the
 * page does not render it. */
export const regionFrom = (html: string, selector: string): string =>
  requireValue(
    pageRoot(html).querySelector(selector),
    `The page renders no ${selector} region`,
  ).outerHTML;

/** Hold one page region to its own copy of the picture. A match anywhere else
 * on the page never satisfies this. */
export const regionShowsPicture = (
  html: string,
  selector: string,
  world: TicketsWorld,
): void => {
  showsPicture(regionFrom(html, selector), pictureTag(world));
};

/** Hold the page as a whole to the picture: it shows at its own address, and
 * no reference stays anywhere on the page. */
export const pageShowsPicture = (html: string, world: TicketsWorld): void => {
  showsPicture(html, pictureTag(world));
};

/** The picture the story named, uploaded now. The world keeps it as the
 * picture the story's reference points at; the caller writes the words that
 * name it. */
export const uploadsAPicture: ReadAboutOneThing<NoteImage> = async (
  world,
  name,
) => {
  const image = await makeImage(name);
  const picture: NoteImage = {
    alt: name,
    filename: image.filename,
    id: image.id,
    noteText: "",
  };
  world.noteImage = picture;
  return picture;
};

/** What a note story gets back from seeding its person: the attendee row, the
 * picture, and the note typed around the picture's reference. */
type TypedNoteWithPicture = {
  attendeeId: number;
  picture: NoteImage;
  typed: string;
};

/** Seeds one note listing's person: the world, who they are, the picture's
 * name, and the words typed before the picture's reference. */
type SeedsANote = (
  world: TicketsWorld,
  who: string,
  name: string,
  wordsBefore: string,
) => Promise<TypedNoteWithPicture>;

/** Someone booked onto the note listing under their own email, with a
 * picture uploaded and the note typed around the picture's reference. The
 * world remembers the person and the picture; the caller writes the note
 * where their story does. */
export const typedNoteWithPicture: SeedsANote = async (
  world,
  who,
  name,
  wordsBefore,
) => {
  const listing = await createTestListing({ name: NOTE_LISTING });
  const attendee = await createAttendeeOn(listing, who, emailFor(who));
  const picture = await uploadsAPicture(world, name);
  world.attendeeId = attendee.id;
  world.things.remember("record", who, attendee.id);
  world.things.remember("listing", NOTE_LISTING, listing);
  const typed = `${wordsBefore} ![${name}](img#${picture.id})`;
  return { attendeeId: attendee.id, picture, typed };
};

/** The organiser booked someone onto the note listing and wrote a note that
 * names the picture. The note goes in through the real note form, so the row
 * the site keeps is the one a browser would have made. */
export const notedAboutWithPicture = async (
  world: TicketsWorld,
  who: string,
  noteText: string,
  name: string,
): Promise<void> => {
  const { attendeeId, picture, typed } = await typedNoteWithPicture(
    world,
    who,
    name,
    noteText,
  );
  await adminFormPost(`/admin/attendee/${attendeeId}/note`, { note: typed });
  const [row] = await getNoteRows("attendee", [attendeeId]);
  world.noteImage = { ...picture, noteId: row!.id, noteText: typed };
};

/** The note page's own address for the note a story wrote. */
export const noteDeletePath = (world: TicketsWorld): string => {
  const noteId = world.noteImage?.noteId;
  expect(noteId).toBeDefined();
  return `/admin/attendee/${world.attendeeId}/note/${noteId}/delete`;
};
