import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getListingWithCount, updateListing } from "#db/listings/records.ts";
import { handleRequest } from "#routes";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  withBunnyStorageStub,
  withExpectedError,
  withStorageMock,
} from "#test-utils/mocks.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import {
  setupListingAndLogin,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

/** Submit a POST to /admin/listing/:id/attachment/delete */
const submitAttachmentDelete = (
  listingId: number,
  cookie: string,
  csrfToken: string,
): Promise<Response> =>
  handleRequest(
    mockFormRequest(
      `/admin/listing/${listingId}/attachment/delete`,
      { csrfToken },
      cookie,
    ),
  );

describeWithEnv(
  "server images > attachment delete",
  {
    db: true,
    env: {
      STORAGE_ZONE_KEY: "testkey",
      STORAGE_ZONE_NAME: "testzone",
    },
  },
  () => {
    describe("POST /admin/listing/:id/attachment/delete", () => {
      it("removes attachment from listing and storage", async () => {
        const { listing, cookie, csrfToken } = await setupListingAndLogin();
        await updateListing(listing.id, {
          attachmentName: "file.pdf",
          attachmentUrl: "to-delete.pdf",
        });

        await withStorageMock(async () => {
          const response = await submitAttachmentDelete(
            listing.id,
            cookie,
            csrfToken,
          );
          await expectFlashRedirect(
            `/admin/listing/${listing.id}`,
            "Attachment removed",
          )(response);

          const updated = await getListingWithCount(listing.id);
          expect(updated?.attachmentUrl).toBe("");
          expect(updated?.attachmentName).toBe("");
        });
      });

      it("redirects when listing has no attachment", async () => {
        const { listing, cookie, csrfToken } = await setupListingAndLogin();

        const response = await submitAttachmentDelete(
          listing.id,
          cookie,
          csrfToken,
        );
        await expectFlashRedirect(
          `/admin/listing/${listing.id}`,
          "Attachment removed",
        )(response);
      });

      for (const failure of ["network", "HTTP"] as const) {
        it(`keeps the attachment linked when deletion has a ${failure} error`, async () => {
          const { listing, cookie, csrfToken } = await setupListingAndLogin();
          await updateListing(listing.id, {
            attachmentName: "guide.pdf",
            attachmentUrl: "delete-fails.pdf",
          });

          await withExpectedError(() =>
            withBunnyStorageStub(
              () => {
                if (failure === "network")
                  throw new Error("Private provider detail");
                return new Response("Private provider detail", { status: 403 });
              },
              async () => {
                const response = await submitAttachmentDelete(
                  listing.id,
                  cookie,
                  csrfToken,
                );
                const html = await expectFormError(
                  response,
                  "Attachment removal failed",
                  502,
                );
                expect(html).not.toContain("Private provider detail");
              },
            ),
          );

          const updated = await getListingWithCount(listing.id);
          expect(updated?.attachmentUrl).toBe("delete-fails.pdf");
          expect(updated?.attachmentName).toBe("guide.pdf");
        });
      }

      it("does not unlink a replacement that arrived during removal", async () => {
        const { listing, cookie, csrfToken } = await setupListingAndLogin();
        await updateListing(listing.id, {
          attachmentName: "first.pdf",
          attachmentUrl: "first-file.pdf",
        });
        const replacement = {
          attachmentName: "next.pdf",
          attachmentUrl: "next-file.pdf",
        };

        await withBunnyStorageStub(
          async () => {
            await updateListing(listing.id, replacement);
            return new Response(null);
          },
          async () => {
            const response = await submitAttachmentDelete(
              listing.id,
              cookie,
              csrfToken,
            );
            await expectFormError(response, "The attachment changed.", 409);
          },
        );

        expect(await getListingWithCount(listing.id)).toMatchObject(
          replacement,
        );
      });

      it("returns 404 for non-existent listing", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        const response = await submitAttachmentDelete(9999, cookie, csrfToken);
        expect(response.status).toBe(404);
      });
    });
  },
);
