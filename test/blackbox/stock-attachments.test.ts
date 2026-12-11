import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { createdId } from "#test/blackbox/seed.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock-items.ts";
import { imageUploadBody, postImageUpload } from "#test-utils/admin-images.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";
import { runWrite } from "#test-utils/raw-db.ts";
import { loginAsAdmin } from "#test-utils/session.ts";

const attachmentRecord = async (target: "items" | "locations") => {
  const { api, app, bin } = await stockRoom();
  const { id } =
    target === "items" ? await addItem(api, itemBody({ bin })) : bin;
  return {
    api,
    app,
    endpoint: `/api/admin/stock-${target}/${id}`,
    page: `/admin/stock/${target}/${id}`,
  };
};

for (const target of ["items", "locations"] as const) {
  describeWithEnv(
    `warehouse ${target} attachments`,
    { db: true, storage: "local" },
    () => {
      it("answers not found before it validates attachments for a missing record", async () => {
        const { api } = await attachmentRecord(target);
        const missing = `/api/admin/stock-${target}/999999`;
        const invalidImage = {
          ...(await imageUploadBody("Missing")),
          file: "!",
        };
        expect(
          await api.statusOf("POST", `${missing}/notes`, { note: " " }),
        ).toBe(404);
        expect(
          await api.statusOf("POST", `${missing}/images`, invalidImage),
        ).toBe(404);
      });

      it("shares notes with the stock page and deletes only the named note", async () => {
        const { api, app, endpoint, page } = await attachmentRecord(target);
        const collection = `${endpoint}/notes`;
        const note = await createdId(api, collection, "note", {
          note: "Pack it dry",
        });
        const kept = await createdId(api, collection, "note", {
          note: "Label it outside",
        });
        expect((await app.get(page)).html).toContain("Pack it dry");
        expect(
          await api.statusOf("DELETE", collection, { note_id: note }),
        ).toBe(200);
        expect(
          await api.statusOf("DELETE", collection, { note_id: note }),
        ).toBe(404);
        expect((await api.get(collection)).body).toEqual({
          notes: [
            expect.objectContaining({ id: kept, note: "Label it outside" }),
          ],
        });
        expect(await api.statusOf("POST", collection, { note: "   " })).toBe(
          400,
        );
        expect(
          await api.statusOf(
            "POST",
            `/api/admin/stock-${target}/999999/notes`,
            {
              note: "Orphan note",
            },
          ),
        ).toBe(404);
      });

      it("keeps one order across both surfaces and refuses an unavailable image", async () => {
        const { api, app, endpoint, page } = await attachmentRecord(target);
        const collection = `${endpoint}/images`;
        const upload = await imageUploadBody("Front");
        const first = await createdId(api, collection, "image", upload);
        const second = await createdId(
          api,
          collection,
          "image",
          await imageUploadBody("Back"),
        );
        expect(
          await api.put(collection, { image_ids: [second, first] }),
        ).toEqual({
          body: { image_ids: [second, first] },
          status: 200,
        });
        expect(
          await api.statusOf("PUT", collection, { image_ids: [first, 999999] }),
        ).toBe(409);
        expect(
          await api.statusOf(
            "PUT",
            `/api/admin/stock-${target}/999999/images`,
            { image_ids: [first] },
          ),
        ).toBe(404);
        expect(
          await api.statusOf(
            "POST",
            `/api/admin/stock-${target}/999999/images`,
            upload,
          ),
        ).toBe(404);
        expect(
          await api.statusOf("POST", collection, {
            ...upload,
            file: btoa("not-an-image"),
          }),
        ).toBe(400);
        expect((await api.get(collection)).body).toEqual({
          images: [
            expect.objectContaining({ id: second, name: "Back" }),
            expect.objectContaining({ id: first, name: "Front" }),
          ],
        });
        await app.submit(`${page}/images`, {
          imageIds: null,
        });
        expect(await api.get(collection)).toEqual({
          body: { images: [] },
          status: 200,
        });
      });
    },
  );
}

describeWithEnv(
  "warehouse attachments without file storage",
  { db: true },
  () => {
    it("refuses image routes when file storage is off and keeps validation errors on existing records", async () => {
      const { api, endpoint } = await attachmentRecord("items");
      expect(await api.statusOf("GET", `${endpoint}/images`)).toBe(400);
      expect(await api.statusOf("POST", `${endpoint}/notes`, {})).toBe(400);
    });
  },
);

describeWithEnv(
  "warehouse attachment form validation and concurrent deletion",
  { db: true, storage: "local" },
  () => {
    it("redirects invalid or unavailable form image choices and answers 404 when the record or note vanishes before the write", async () => {
      const { api, app, bin } = await stockRoom();
      const { cookie, csrfToken } = await loginAsAdmin();

      // Invalid and unavailable imageIds on the HTML form redirect with a flash.
      const item = await addItem(api, itemBody({ bin }));
      const imagesPage = await app.get(`/admin/stock/items/${item.id}/images`);
      expect(
        (
          await app.submitPage(
            imagesPage,
            `/admin/stock/items/${item.id}/images`,
            { imageIds: "not-an-id" },
          )
        ).status,
      ).toBe(302);
      expect(
        (
          await app.submitPage(
            imagesPage,
            `/admin/stock/items/${item.id}/images`,
            { imageIds: "999999" },
          )
        ).status,
      ).toBe(302);

      // Deleting a note that already left answers 404.
      const noteId = await createdId(
        api,
        `/api/admin/stock-items/${item.id}/notes`,
        "note",
        { note: "Vanishing note" },
      );
      const noteDeletePage = await app.get(
        `/admin/stock/items/${item.id}/note/${noteId}/delete`,
      );
      await runWrite(sql`DELETE FROM system_notes WHERE id = ${noteId}`);
      expect(
        (
          await app.submitPage(
            noteDeletePage,
            `/admin/stock/items/${item.id}/note/${noteId}/delete`,
          )
        ).status,
      ).toBe(404);

      // Concurrent delete of the stock item before image save answers 404.
      {
        using _delItem = writeBeforeTransaction(
          sql`DELETE FROM stock_items WHERE id = ${item.id}`,
        );
        expect(
          (
            await app.submitPage(
              imagesPage,
              `/admin/stock/items/${item.id}/images`,
              { imageIds: null },
            )
          ).status,
        ).toBe(404);
      }

      // Adding a note to a stock item that already left answers 404.
      const itemForNote = await addItem(
        api,
        itemBody({ bin }, { sku: "VANISH-NOTE" }),
      );
      const addNotePage = await app.get(
        `/admin/stock/items/${itemForNote.id}/note`,
      );
      await runWrite(sql`DELETE FROM stock_items WHERE id = ${itemForNote.id}`);
      expect(
        (
          await app.submitPage(
            addNotePage,
            `/admin/stock/items/${itemForNote.id}/note`,
            { note: "Late note" },
          )
        ).status,
      ).toBe(404);

      // Concurrent delete of the stock item before multipart image upload answers 404.
      const itemForUpload = await addItem(
        api,
        itemBody({ bin }, { sku: "VANISH-UPLOAD" }),
      );
      {
        using _delItem = writeBeforeTransaction(
          sql`DELETE FROM stock_items WHERE id = ${itemForUpload.id}`,
        );
        expect(
          (
            await postImageUpload(
              `/admin/stock/items/${itemForUpload.id}/images/upload`,
              cookie,
              csrfToken,
              "Orphan",
            )
          ).status,
        ).toBe(404);
      }
    });
  },
);
