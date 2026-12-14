/**
 * Every noted record kind (`attendee`, `group`, `listing`, `stock_item`,
 * `stock_location`) shares the four record-note routes (add GET/POST, delete
 * GET/POST) and role-gated record-page banner / add-note link:
 * - Staff (owner & manager) see the "Add a note" link and decrypted notes.
 * - Content-only editors see neither the notes banner nor the add-note link.
 * - Add GET/POST preserves optional `return_url`, rejects blank notes with 400,
 *   and 404s missing records.
 * - Delete GET/POST preserves optional `return_url`, removes the note, and 404s
 *   missing notes.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { openShop } from "#test/blackbox/seed.ts";
import { boxText, followTo, formToken } from "#test/blackbox/settings.ts";
import { seedAllSubjects } from "#test/blackbox/shop-subjects.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

interface NotedSubject {
  /** Page an editor can open on this record (when the record has editor access). */
  editorPath?: string;
  kind: string;
  missingNotePath: string;
  noteBase: string;
  recordPath: string;
}

/** Extract the delete path of a note linked from a record page. */
const noteDeleteHref = (html: string, noteBase: string): string => {
  const escaped = noteBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(new RegExp(`href="(${escaped}/\\d+/delete[^"]*)"`));
  expect(match, `expected delete link under ${noteBase}`).not.toBeNull();
  return match![1]!.replaceAll("&amp;", "&");
};

describeWithEnv("blackbox > record notes", { db: true }, () => {
  it("runs the full add/delete lifecycle, return_url handling, 400/404 guards, and staff vs editor visibility across all 5 record kinds", async () => {
    const shop = await openShop();
    const { app } = shop;
    const csrfToken = await formToken(app);
    const s = await seedAllSubjects(shop);

    const subjects: readonly NotedSubject[] = [
      {
        kind: "attendee",
        missingNotePath: "/admin/attendee/999999/note",
        noteBase: `/admin/attendee/${s.attendeeId}/note`,
        recordPath: `/admin/attendees/${s.attendeeId}`,
      },
      {
        editorPath: `/admin/groups/${s.groupId}/edit`,
        kind: "group",
        missingNotePath: "/admin/groups/999999/note",
        noteBase: `/admin/groups/${s.groupId}/note`,
        recordPath: `/admin/groups/${s.groupId}`,
      },
      {
        editorPath: `/admin/listing/${s.listing.id}/edit`,
        kind: "listing",
        missingNotePath: "/admin/listing/999999/note",
        noteBase: `/admin/listing/${s.listing.id}/note`,
        recordPath: `/admin/listing/${s.listing.id}`,
      },
      {
        kind: "stock_item",
        missingNotePath: "/admin/stock/items/999999/note",
        noteBase: `/admin/stock/items/${s.stockItemId}/note`,
        recordPath: `/admin/stock/items/${s.stockItemId}`,
      },
      {
        kind: "stock_location",
        missingNotePath: "/admin/stock/locations/999999/note",
        noteBase: `/admin/stock/locations/${s.stockLocationId}/note`,
        recordPath: `/admin/stock/locations/${s.stockLocationId}`,
      },
    ];

    const editor = createApp(
      inProcess,
      (await createTestEditorSession()).cookie,
    );
    const manager = createApp(inProcess, await createTestManagerSession());

    for (const subject of subjects) {
      const { kind, noteBase, recordPath } = subject;

      // Record page offers "Add a note" returning to the record page for owner & manager.
      const expectedAddHref = `${noteBase}?return_url=${encodeURIComponent(recordPath)}`;
      expect(
        (await app.get(recordPath)).html,
        `${kind}: owner add link`,
      ).toContain(expectedAddHref);
      expect(
        (await manager.get(recordPath)).html,
        `${kind}: manager add link`,
      ).toContain(expectedAddHref);

      // addGet without return_url defaults hidden returnUrl to recordPath; with return_url carries it.
      const addDefault = await app.get(noteBase);
      expect(addDefault.status, `${kind}: addGet`).toBe(200);
      expect(addDefault.html).toContain('name="note"');
      expect(boxText(addDefault.html, "returnUrl")).toBe(recordPath);

      const addCustom = await app.get(
        `${noteBase}?return_url=${encodeURIComponent("/admin/somewhere")}`,
      );
      expect(addCustom.status, `${kind}: addGet return_url`).toBe(200);
      expect(addCustom.html).toContain(
        'name="returnUrl" type="hidden" value="/admin/somewhere"',
      );

      // Blank note re-renders with 400 and writes no note onto the record.
      const blank = await app.postRaw(noteBase, { csrfToken, note: "   " });
      expect(blank.status, `${kind}: blank 400`).toBe(400);
      expect(blank.html).toContain("Enter a note before saving.");
      expect(
        (await app.get(recordPath)).html,
        `${kind}: blank wrote no note`,
      ).not.toContain(`${noteBase}/`);

      // Add note without returnUrl redirects to recordPath and shows on banner.
      const firstNote = `Check ${kind} wording`;
      const added = await app.postRaw(noteBase, { csrfToken, note: firstNote });
      const shown = await followTo(app, added, recordPath, "Note added.");
      expect(shown.html, `${kind}: note shown to owner`).toContain(firstNote);

      // Manager sees the note on the record page too.
      const managerView = await manager.get(recordPath);
      expect(managerView.html, `${kind}: note shown to manager`).toContain(
        firstNote,
      );

      // Content-only editor sees neither the banner note nor the add-note link.
      if (subject.editorPath !== undefined) {
        const editorView = await editor.get(subject.editorPath);
        expect(editorView.status, `${kind}: editor page 200`).toBe(200);
        expect(editorView.html, `${kind}: editor hides note`).not.toContain(
          firstNote,
        );
        expect(editorView.html, `${kind}: editor hides add link`).not.toContain(
          noteBase,
        );
      }

      // Add a second note with explicit returnUrl -> redirects there.
      const secondNote = `Second ${kind} note`;
      const addedWithReturn = await app.postRaw(noteBase, {
        csrfToken,
        note: secondNote,
        returnUrl: "/admin/listings",
      });
      await followTo(app, addedWithReturn, "/admin/listings", "Note added.");

      // Delete GET carries return_url and shows note text; delete POST removes it and redirects.
      const deleteHref = noteDeleteHref(
        (await app.get(recordPath)).html,
        noteBase,
      );
      const deletePath = deleteHref.split("?")[0]!;
      const deletePage = await app.get(
        `${deletePath}?return_url=${encodeURIComponent("/admin/somewhere")}`,
      );
      expect(deletePage.status, `${kind}: deleteGet 200`).toBe(200);
      expectIncludesAll(deletePage.html, [
        firstNote,
        'name="returnUrl" type="hidden" value="/admin/somewhere"',
      ]);

      const deleted = await app.postRaw(deletePath, {
        csrfToken,
        returnUrl: "/admin/listings",
      });
      await followTo(app, deleted, "/admin/listings", "Note deleted.");
      const afterDelete = await app.get(recordPath);
      expect(afterDelete.html, `${kind}: deleted note gone`).not.toContain(
        firstNote,
      );
      expect(afterDelete.html, `${kind}: second note kept`).toContain(
        secondNote,
      );

      // Missing record and missing note answer 404 on GET and POST.
      expect((await app.get(subject.missingNotePath)).status).toBe(404);
      expect(
        (
          await app.postRaw(subject.missingNotePath, {
            csrfToken,
            note: "Ghost",
          })
        ).status,
      ).toBe(404);
      expect((await app.get(`${noteBase}/424242/delete`)).status).toBe(404);
      expect(
        (await app.postRaw(`${noteBase}/424242/delete`, { csrfToken })).status,
      ).toBe(404);
    }
  });
});
