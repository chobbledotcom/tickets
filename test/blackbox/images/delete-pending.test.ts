/**
 * Black-box coverage for pending image deletions: failed storage cleanup keeps
 * the image flagged `delete_pending`, hides its URLs and edit form, shows a
 * retry link (hidden in read-only mode), and handles concurrent row removal.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import {
  createdId,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { formToken, refusedPage } from "#test/blackbox/settings.ts";
import { imageUploadBody } from "#test-utils/admin-images.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  cdnOkResponse,
  withBunnyStorageStub,
  withCdnRejecting,
  withExpectedError,
  withStorageMock,
} from "#test-utils/mocks.ts";
import { runWrite } from "#test-utils/raw-db.ts";

describeWithEnv(
  "blackbox > pending image deletion",
  { db: true, storage: "cdn" },
  () => {
    it("keeps a failed delete retryable across admin pages and API, then handles concurrent removal", async () => {
      const app = await loggedInWithFeatures();
      const api = await openApi(app);
      const upload = await imageUploadBody("Banner");

      await withStorageMock(async () => {
        await createdId(api, "/api/admin/images", "image", upload);
      });
      const listed = (await api.get("/api/admin/images")).body as {
        images: { id: number }[];
      };
      const id = listed.images[0]!.id;

      // First delete fails at CDN storage: row remains with delete_pending = true.
      await withExpectedError(() =>
        withCdnRejecting(new Error("cdn down"), async () => {
          expect(
            await api.statusOf("DELETE", `/api/admin/images/${id}`, {
              confirm_identifier: "Banner",
            }),
          ).toBe(502);
        }),
      );

      const apiPending = (await api.get("/api/admin/images")).body as {
        images: {
          delete_pending: boolean;
          id: number;
          thumb_url: string;
          url: string;
        }[];
      };
      expect(apiPending.images).toEqual([
        expect.objectContaining({
          delete_pending: true,
          id,
          thumb_url: "",
          url: "",
        }),
      ]);

      // Admin library renders the pending notice and retry link; read-only hides retry.
      const library = await app.get("/admin/images");
      expect(library.html).toContain(t("images.delete.pending"));
      expect(library.html).toContain(`/admin/images/${id}/delete`);

      {
        using _readOnly = withEnv({
          READ_ONLY_FROM: "2020-01-01T00:00:00.000Z",
        });
        const readOnlyLibrary = await app.get("/admin/images");
        expect(readOnlyLibrary.html).toContain(t("images.delete.pending"));
        expect(readOnlyLibrary.html).not.toContain(
          `/admin/images/${id}/delete`,
        );
      }

      const edit = await app.get(`/admin/images/${id}/edit`);
      const retry = refusedPage(edit, 409);
      expect(retry.html).toContain(t("images.delete.pending"));
      expect(retry.html).toContain(`action="/admin/images/${id}/delete"`);

      const stale = await app.postRaw(`/admin/images/${id}/edit`, {
        altText: "Private draft",
        confirmIdentifier: "Do not confirm",
        csrfToken: await formToken(app),
        name: "New banner",
        returnUrl: "/admin/settings",
      });
      const blocked = refusedPage(stale, 409);
      expect(blocked.html).toContain(t("images.delete.pending"));
      expect(blocked.html).toContain(`action="/admin/images/${id}/delete"`);
      expect(blocked.html).not.toContain("Private draft");
      expect(blocked.html).not.toContain("Do not confirm");

      // Concurrent delete finishing after the DB row already left answers 404.
      await withBunnyStorageStub(
        async (_url, init) => {
          if (init?.method === "DELETE") {
            await runWrite(sql`DELETE FROM images WHERE id = ${id}`);
          }
          return cdnOkResponse();
        },
        async () => {
          expect(
            await api.statusOf("DELETE", `/api/admin/images/${id}`, {
              confirm_identifier: "Banner",
            }),
          ).toBe(404);
        },
      );
    });
  },
);
