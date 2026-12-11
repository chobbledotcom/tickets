import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createdId } from "#test/blackbox/seed.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock-items.ts";
import { imageUploadBody } from "#test-utils/admin-images.ts";
import { describeWithEnv } from "#test-utils/db.ts";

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
