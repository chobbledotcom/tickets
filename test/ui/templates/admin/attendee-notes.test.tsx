import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { SystemNote } from "#db/notes/types.ts";
import {
  AddNoteLink,
  AttendeeNotesSection,
  AttendeeNotesSummary,
  adminNoteDeletePage,
  adminNoteNewPage,
} from "#templates/admin/attendee-notes.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";

const owner = surfaceCtx("owner", false, "money");
const manager = surfaceCtx("manager", false, "money");

const note = (overrides: Partial<SystemNote> = {}): SystemNote => ({
  created: "2026-06-23T10:00:00.000Z",
  entityId: 5,
  id: 1,
  note: "Refunded — see the [ledger](/admin/ledger?attendee=5).",
  type: "system",
  ...overrides,
});

describe("AttendeeNotesSection", () => {
  beforeAll(setupAdminPageTest);

  it("renders a system note as a red alert with its markdown link", () => {
    const html = String(
      <AttendeeNotesSection notes={[note()]} surface={owner} />,
    );
    expectIncludesAll(html, [
      "system-note-alert",
      'role="alert"',
      // The markdown body is rendered — for an OWNER the ledger link survives.
      'href="/admin/ledger?attendee=5"',
      // The × opens the are-you-sure delete page, returning to the attendee page.
      "/admin/attendee/5/note/1/delete?return_url=%2Fadmin%2Fattendees%2F5",
    ]);
  });

  it("demotes the ledger link to plain text for a non-owner admin", () => {
    const html = String(
      <AttendeeNotesSection notes={[note()]} surface={manager} />,
    );
    // The words stay, the owner-only link goes — a rendered link is a promise
    // that it works, and only owners may open the ledger pages.
    assertStringIncludes(html, "see the ledger");
    assert(!html.includes('href="/admin/ledger?attendee=5"'));
  });

  it("demotes the attendee ledger-tab link too, not just standalone /admin/ledger", () => {
    // The attendee page's ledger tab (/admin/attendees/:id/ledger) is also
    // owner-only — PaymentDetails links to it, and an operator could paste it
    // into a note. Without catching it, a non-owner would see a dead link.
    const ledgerTabNote = note({
      note: "Check the [ledger](/admin/attendees/5/ledger).",
    });
    const staffHtml = String(
      <AttendeeNotesSection notes={[ledgerTabNote]} surface={manager} />,
    );
    assertStringIncludes(staffHtml, "Check the ledger");
    assert(!staffHtml.includes('href="/admin/attendees/5/ledger"'));

    const ownerHtml = String(
      <AttendeeNotesSection notes={[ledgerTabNote]} surface={owner} />,
    );
    assertStringIncludes(ownerHtml, 'href="/admin/attendees/5/ledger"');
  });

  it("keeps the customer tab but not the standalone link when Money is off", () => {
    const html = String(
      <AttendeeNotesSection
        notes={[
          note(),
          note({ id: 2, note: "See the [order](/admin/attendees/5/ledger)." }),
        ]}
        surface={surfaceCtx("owner", false)}
      />,
    );
    expectIncludesAll(html, [
      "see the ledger",
      'href="/admin/attendees/5/ledger"',
    ]);
    expect(html).not.toContain('href="/admin/ledger');
  });

  it("renders an owner note without the alert styling", () => {
    const html = String(
      <AttendeeNotesSection
        notes={[note({ note: "private reminder", type: "owner" })]}
        surface={manager}
      />,
    );
    assertStringIncludes(html, "private reminder");
    assert(!html.includes("system-note-alert"));
  });

  it("renders nothing when there are no notes", () => {
    // The empty section is dropped entirely (null renders as "" inside its
    // parent fragment) — the "Add a note" affordance now lives beside the page
    // heading (see AddNoteLink), not here.
    expect(AttendeeNotesSection({ notes: [], surface: manager })).toBeNull();
  });

  it("hides the delete link in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = String(
      <AttendeeNotesSection notes={[note()]} surface={owner} />,
    );
    assertStringIncludes(html, "Refunded");
    assert(!html.includes("/admin/attendee/5/note/1/delete"));
  });
});

describe("AddNoteLink", () => {
  beforeAll(setupAdminPageTest);

  it("links to the add-note page, returning to the attendee page", () => {
    const html = String(
      <AddNoteLink href="/admin/attendee/7/note?return_url=%2Fadmin%2Fattendees%2F7" />,
    );
    assertStringIncludes(
      html,
      "/admin/attendee/7/note?return_url=%2Fadmin%2Fattendees%2F7",
    );
  });
});

describe("AttendeeNotesSummary", () => {
  beforeAll(setupAdminPageTest);

  it("renders an expandable grouped by attendee with the count", () => {
    const names = new Map([
      [5, "Alice"],
      [6, "Bob"],
    ]);
    const html = String(
      <AttendeeNotesSummary
        names={names}
        notes={[
          note({ entityId: 5, id: 1, note: "first" }),
          note({ entityId: 5, id: 2, note: "second" }),
          note({ entityId: 6, id: 3, note: "other" }),
        ]}
        surface={manager}
      />,
    );
    expectIncludesAll(html, [
      "<details",
      "2 customers have notes",
      'href="/admin/attendees/5"',
      "Alice",
      "first",
      "other",
    ]);
  });

  it("falls back to the id when a name is unknown", () => {
    const html = String(
      <AttendeeNotesSummary
        names={new Map()}
        notes={[note({ entityId: 9 })]}
        surface={manager}
      />,
    );
    assertStringIncludes(html, "#9");
  });

  it("demotes a note's ledger link for non-owners but keeps it for owners", () => {
    // A rendered link is a promise that it works: the ledger pages are
    // owner-only, so a non-owner sees the words without the link.
    const staffHtml = String(
      <AttendeeNotesSummary
        names={new Map([[5, "Alice"]])}
        notes={[note({ entityId: 5 })]}
        surface={manager}
      />,
    );
    assertStringIncludes(staffHtml, "see the ledger");
    assert(!staffHtml.includes('href="/admin/ledger?attendee=5"'));

    const ownerHtml = String(
      <AttendeeNotesSummary
        names={new Map([[5, "Alice"]])}
        notes={[note({ entityId: 5 })]}
        surface={owner}
      />,
    );
    assertStringIncludes(ownerHtml, 'href="/admin/ledger?attendee=5"');
  });

  it("renders nothing when there are no notes", () => {
    const html = String(
      <AttendeeNotesSummary names={new Map()} notes={[]} surface={manager} />,
    );
    assert(!html.includes("<details"));
    assert(!html.includes("have notes"));
  });
});

describe("adminNoteNewPage", () => {
  beforeAll(setupAdminPageTest);

  it("renders the add form scoped to the attendee", () => {
    const html = adminNoteNewPage({
      noteAction: "/admin/attendee/5/note",
      recordName: "Alice Example",
      returnUrl: "/admin/attendees/5",
      route: "attendeeNote",
      session: OWNER_SESSION,
    });
    expectIncludesAll(html, [
      "Add a note for Alice Example",
      'action="/admin/attendee/5/note"',
      'name="note"',
      'name="csrfToken"',
      'name="returnUrl" type="hidden" value="/admin/attendees/5"',
    ]);
  });

  it("shows a flash error when re-rendered after a rejected save", () => {
    const html = adminNoteNewPage({
      error: "Enter a note before saving.",
      noteAction: "/admin/attendee/5/note",
      recordName: "Alice",
      returnUrl: "",
      route: "attendeeNote",
      session: OWNER_SESSION,
    });
    assertStringIncludes(html, "Enter a note before saving.");
  });
});

describe("adminNoteDeletePage", () => {
  beforeAll(setupAdminPageTest);

  it("asks for confirmation without a copy/paste field", () => {
    const html = adminNoteDeletePage({
      note: note({ note: "delete this" }),
      noteAction: (note) =>
        `/admin/attendee/${note.entityId}/note/${note.id}/delete`,
      returnUrl: "/admin/attendees/5",
      route: "attendeeNote",
      session: OWNER_SESSION,
    });
    expectIncludesAll(html, [
      "Are you sure",
      "delete this",
      'action="/admin/attendee/5/note/1/delete"',
    ]);
    // The intermediate page is deliberately NOT the copy/paste confirmation.
    assert(!html.includes('name="confirmIdentifier"'));
    // It bounces back via return_url.
    assertStringIncludes(html, 'value="/admin/attendees/5"');
  });
});
