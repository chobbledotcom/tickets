import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { createdId } from "#test/blackbox/seed.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock-items.ts";
import {
  expectUploadCleanedOnConcurrentDelete,
  imageUploadBody,
} from "#test-utils/admin-images.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withCdnRejecting, withExpectedError } from "#test-utils/mocks.ts";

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
  "warehouse attachment API upload races and storage errors",
  { db: true, storage: "cdn" },
  () => {
    it("answers 404 when the record vanishes before the upload transaction commits and 400 when storage rejects", async () => {
      const { api, bin } = await stockRoom();
      const item = await addItem(api, itemBody({ bin }));
      const upload = await imageUploadBody("Race photo");

      // Storage upload failure answers 400 with the upload error detail and inserts no image.
      await withExpectedError(() =>
        withCdnRejecting(new Error("cdn down"), async () => {
          const failed = await api.post(
            `/api/admin/stock-items/${item.id}/images`,
            upload,
          );
          expect(failed.status).toBe(400);
          expect((failed.body as { error: string }).error).toContain(
            "Image upload failed",
          );
        }),
      );
      expect(
        ((await api.get("/api/admin/images")).body as { images: unknown[] })
          .images,
      ).toEqual([]);

      // Concurrent delete after the existence pre-check and before the DB transaction answers 404,
      // cleans up both uploaded files, and leaves no orphan image row.
      await expectUploadCleanedOnConcurrentDelete(
        sql`DELETE FROM stock_items WHERE id = ${item.id}`,
        () =>
          api.statusOf(
            "POST",
            `/api/admin/stock-items/${item.id}/images`,
            upload,
          ),
      );
      expect(
        ((await api.get("/api/admin/images")).body as { images: unknown[] })
          .images,
      ).toEqual([]);
    });
  },
);
