import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getNoteRows, getNotesFor } from "#db/notes/queries.ts";
import { attendeeNotes } from "#db/notes/target.ts";
import { t } from "#i18n";
import { setupAdminTest } from "#test-utils/admin-fixture.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

describeWithEnv("admin > attendee notes routes", { db: true }, () => {
  it("GET renders the add-note form for an existing attendee", async () => {
    const { attendee } = await setupAdminTest();
    const response = await adminGet(`/admin/attendee/${attendee.id}/note`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      `action="/admin/attendee/${attendee.id}/note"`,
      'name="note"',
    ]);
  });

  it("POST creates an owner note and returns to return_url", async () => {
    const { attendee, listing } = await setupAdminTest();
    const returnUrl = `/admin/listing/${listing.id}`;
    const { response } = await adminFormPost(
      `/admin/attendee/${attendee.id}/note`,
      { note: "Spoke to them on the phone", returnUrl },
    );
    // Redirects to the return target with a SUCCESS flash naming the action.
    expectRedirectWithFlash(returnUrl, t("notes.added"))(response);

    const notes = await getNotesFor(
      attendeeNotes(attendee.id),
      await getTestPrivateKey(),
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      note: "Spoke to them on the phone",
      type: "owner",
    });
  });

  it("keeps note links and completed changes on this site", async () => {
    const { attendee } = await setupAdminTest();
    const path = `/admin/attendee/${attendee.id}/note`;
    const fallback = `/admin/attendees/${attendee.id}`;
    const returnUrl = "https://example.org/outside";
    const page = await adminGet(`${path}?return_url=${returnUrl}`);
    const html = await page.text();
    expectIncludesAll(html, [
      `href="${fallback}"`,
      `name="returnUrl" type="hidden" value="${fallback}"`,
    ]);
    expect(html).not.toContain(`href="${returnUrl}"`);
    const added = await adminFormPost(path, { note: "Keep here", returnUrl });
    expectRedirectWithFlash(fallback, t("notes.added"))(added.response);
    const [row] = await getNoteRows("attendee", [attendee.id]);
    const removed = await adminFormPost(`${path}/${row!.id}/delete`, {
      returnUrl: "//example.org/outside",
    });
    expectRedirectWithFlash(fallback, t("notes.deleted"))(removed.response);
    expect(await getNoteRows("attendee", [attendee.id])).toEqual([]);
  });

  it("POST with a blank note re-renders the form with an error and saves nothing", async () => {
    const { attendee } = await setupAdminTest();
    const { response } = await adminFormPost(
      `/admin/attendee/${attendee.id}/note`,
      { note: "   " },
    );
    await expectFormError(response, "Enter a note");
    expect(await getNoteRows("attendee", [attendee.id])).toEqual([]);
  });

  it("GET renders the are-you-sure delete page for a note", async () => {
    const { attendee } = await setupAdminTest();
    await adminFormPost(`/admin/attendee/${attendee.id}/note`, {
      note: "deletable note",
    });
    const [row] = await getNoteRows("attendee", [attendee.id]);

    const response = await adminGet(
      `/admin/attendee/${attendee.id}/note/${row!.id}/delete`,
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, ["Are you sure", "deletable note"]);
    // The intermediate page never asks for the copy/paste confirmation.
    assert(!html.includes('name="confirmIdentifier"'));
  });

  it("GET delete resolves the note's img#N reference", async () => {
    const { attendee } = await setupAdminTest();
    const image = await makeImage("DeletePoster");
    await adminFormPost(`/admin/attendee/${attendee.id}/note`, {
      note: `Remove me. ![DeletePoster](img#${image.id})`,
    });
    const [row] = await getNoteRows("attendee", [attendee.id]);

    const html = await (
      await adminGet(`/admin/attendee/${attendee.id}/note/${row!.id}/delete`)
    ).text();
    assertStringIncludes(
      html,
      `<img src="/image/${image.filename}" alt="DeletePoster">`,
    );
    assert(!html.includes("img#"));
  });

  it("GET delete on a missing note is a 404", async () => {
    const { attendee } = await setupAdminTest();
    const response = await adminGet(
      `/admin/attendee/${attendee.id}/note/424242/delete`,
    );
    expect(response.status).toBe(404);
  });

  it("POST delete removes the note and returns to return_url", async () => {
    const { attendee, listing } = await setupAdminTest();
    await adminFormPost(`/admin/attendee/${attendee.id}/note`, {
      note: "to be deleted",
    });
    const [row] = await getNoteRows("attendee", [attendee.id]);
    const returnUrl = `/admin/listing/${listing.id}`;

    const { response } = await adminFormPost(
      `/admin/attendee/${attendee.id}/note/${row!.id}/delete`,
      { returnUrl },
    );
    // Redirects to the return target with a SUCCESS flash confirming deletion.
    expectRedirectWithFlash(returnUrl, t("notes.deleted"))(response);
    expect(await getNoteRows("attendee", [attendee.id])).toEqual([]);
  });

  it("POST delete on a missing note is a 404", async () => {
    const { attendee } = await setupAdminTest();
    const { response } = await adminFormPost(
      `/admin/attendee/${attendee.id}/note/424242/delete`,
    );

    expect(response.status).toBe(404);
  });
});
