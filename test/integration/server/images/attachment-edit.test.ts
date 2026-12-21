import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getListingWithCount, updateListing } from "#db/listings/records.ts";
import { handleRequest } from "#routes";
import { toMajorUnits } from "#shared/currency.ts";
import { collectItemsAsync } from "#shared/fp-cells.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { PDF_BYTES } from "#test-utils/factories.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import {
  cdnOkResponse,
  withBunnyStorageStub,
  withStorageDisabled,
  withStorageMock,
} from "#test-utils/mocks.ts";
import { mockMultipartRequest } from "#test-utils/request.ts";
import { listingRevision, setupListingAndLogin } from "#test-utils/session.ts";

/** Build form data for listing edit with all required fields */
const editFormData = async (
  listingId: number,
  csrfToken: string,
): Promise<TestFormValues> => {
  const listing = await getListingWithCount(listingId);
  if (!listing) throw new Error(`Listing not found: ${listingId}`);
  return {
    bookableDays: listing.bookableDays,
    closesAtDate: "",
    closesAtTime: "",
    csrfToken,
    dateDate: "",
    dateTime: "",
    description: listing.description,
    durationDays: String(listing.durationDays),
    fields: (listing.fields || "email").split(","),
    listingType: listing.listingType,
    location: listing.location,
    maxAttendees: String(listing.maxAttendees),
    maximumDaysAfter: String(listing.maximumDaysAfter),
    maxPrice: toMajorUnits(listing.maxPrice),
    maxQuantity: String(listing.maxQuantity),
    minimumDaysBefore: String(listing.minimumDaysBefore),
    minQuantity: String(listing.minQuantity),
    name: listing.name,
    reviewedItem: await listingRevision(listingId),
    slug: listing.slug,
    thankYouUrl: listing.thankYouUrl ?? "",
    unitPrice: toMajorUnits(listing.unitPrice),
    webhookUrl: listing.webhookUrl ?? "",
  };
};

const submitEditFile =
  (fieldName: string) =>
  async (
    listingId: number,
    cookie: string,
    csrfToken: string,
    file: { name: string; data: Uint8Array; contentType: string },
    changes: TestFormValues = {},
  ): Promise<Response> => {
    const fields = await editFormData(listingId, csrfToken);
    return handleRequest(
      mockMultipartRequest(
        `/admin/listing/${listingId}/edit`,
        { ...fields, ...changes },
        cookie,
        { fieldName, ...file },
      ),
    );
  };

/** Submit an edit form with an attachment file */
const submitEditAttachment = submitEditFile("attachment");

const submitEditGuidePdf = (
  listingId: number,
  cookie: string,
  csrfToken: string,
): Promise<Response> =>
  submitEditAttachment(listingId, cookie, csrfToken, {
    contentType: "application/pdf",
    data: PDF_BYTES,
    name: "guide.pdf",
  });

const oldFile = { attachmentName: "old.pdf", attachmentUrl: "old-file.pdf" };
const newerFile = {
  attachmentName: "newer.pdf",
  attachmentUrl: "newer-file.pdf",
};

type StorageCall = {
  method: string | undefined;
  filename: string | undefined;
  linked: string | undefined;
};

const observeReplacement = async (
  initialUrl: string,
  duringUpload: (id: number) => Response | Promise<Response>,
  warning?: string,
) => {
  const { listing, cookie, csrfToken } = await setupListingAndLogin();
  const { id } = listing;
  if (initialUrl) await updateListing(id, oldFile);

  const { items: calls } = await collectItemsAsync<StorageCall, void>((emit) =>
    withBunnyStorageStub(
      async (url, init) => {
        const current = await getListingWithCount(id);
        emit({
          filename: url.split("/").at(-1),
          linked: current?.attachmentUrl,
          method: init?.method,
        });
        return init?.method === "PUT" ? duringUpload(id) : new Response(null);
      },
      async () => {
        const response = await submitEditGuidePdf(id, cookie, csrfToken);
        expectRedirectWithFlash(
          `/admin/listing/${id}`,
          warning ? `Listing updated. ${warning}` : "Listing updated",
          !warning,
        )(response);
      },
    ),
  );
  const filename = calls[0]?.filename;
  expect(filename).toMatch(/^[0-9a-f-]{36}-guide\.pdf$/);
  return { calls, filename, updated: await getListingWithCount(id) };
};

describeWithEnv(
  "server images > attachment edit",
  {
    db: true,
    env: {
      STORAGE_ZONE_KEY: "testkey",
      STORAGE_ZONE_NAME: "testzone",
    },
  },
  () => {
    describe("POST /admin/listing/:id/edit (attachment upload via edit form)", () => {
      it("logs diagnostic when attachment field is not a File", async () => {
        const { listing, cookie, csrfToken } = await setupListingAndLogin();

        await withStorageMock(async () => {
          const fields = await editFormData(listing.id, csrfToken);
          // Add attachment as a text field instead of a file
          fields.attachment = "not-a-file";
          const response = await handleRequest(
            mockMultipartRequest(
              `/admin/listing/${listing.id}/edit`,
              fields,
              cookie,
            ),
          );
          await expectFlashRedirect(
            `/admin/listing/${listing.id}`,
            "Listing updated",
          )(response);

          const updated = await getListingWithCount(listing.id);
          expect(updated?.attachmentUrl).toBe("");
        });
      });

      describeWithEnv(
        "when storage is not configured",
        { env: { STORAGE_ZONE_KEY: undefined, STORAGE_ZONE_NAME: undefined } },
        () => {
          it("distinguishes the saved listing from the unavailable upload", async () => {
            await withStorageDisabled(async () => {
              const { listing, cookie, csrfToken } =
                await setupListingAndLogin();

              const response = await submitEditGuidePdf(
                listing.id,
                cookie,
                csrfToken,
              );
              expectRedirectWithFlash(
                `/admin/listing/${listing.id}`,
                "Listing updated. File storage is not configured.",
                false,
              )(response);
              const updated = await getListingWithCount(listing.id);
              expect(updated?.attachmentUrl).toBe("");
            });
          });
        },
      );

      it("uploads attachment and updates listing", async () => {
        const { listing, cookie, csrfToken } = await setupListingAndLogin();

        await withStorageMock(async () => {
          const response = await submitEditGuidePdf(
            listing.id,
            cookie,
            csrfToken,
          );
          await expectFlashRedirect(
            `/admin/listing/${listing.id}`,
            "Listing updated",
          )(response);

          const updated = await getListingWithCount(listing.id);
          expect(updated?.attachmentUrl).toMatch(/guide\.pdf$/);
          expect(updated?.attachmentName).toBe("guide.pdf");
        });
      });

      it("rejects an oversized attachment before it edits the listing", async () => {
        const { listing, cookie, csrfToken } = await setupListingAndLogin();

        const oversized = new Uint8Array(25 * 1024 * 1024 + 1);
        await withStorageMock(async () => {
          const response = await submitEditAttachment(
            listing.id,
            cookie,
            csrfToken,
            {
              contentType: "application/zip",
              data: oversized,
              name: "huge.zip",
            },
            { name: "Must not save" },
          );
          await expectFormError(response, "25MB", 413);
          const updated = await getListingWithCount(listing.id);
          expect(updated?.name).toBe(listing.name);
          expect(updated?.attachmentUrl).toBe("");
        });
      });

      it("links the new file before it deletes the old file", async () => {
        const { calls, filename, updated } = await observeReplacement(
          oldFile.attachmentUrl,
          cdnOkResponse,
        );
        expect(updated).toMatchObject({
          attachmentName: "guide.pdf",
          attachmentUrl: filename,
        });
        expect(calls).toEqual([
          { filename, linked: oldFile.attachmentUrl, method: "PUT" },
          {
            filename: oldFile.attachmentUrl,
            linked: filename,
            method: "DELETE",
          },
        ]);
      });

      it("keeps the old attachment when the new upload fails", async () => {
        const { calls, filename, updated } = await observeReplacement(
          oldFile.attachmentUrl,
          () => new Response("Private provider detail", { status: 403 }),
          "Attachment upload failed. Upload the file from this listing.",
        );
        expect(calls).toEqual([
          { filename, linked: oldFile.attachmentUrl, method: "PUT" },
        ]);
        expect(updated).toMatchObject(oldFile);
      });

      for (const initialUrl of ["", oldFile.attachmentUrl]) {
        it(`keeps a concurrent upload in place of ${initialUrl || "no file"}`, async () => {
          const { calls, filename, updated } = await observeReplacement(
            initialUrl,
            async (id) => {
              await updateListing(id, newerFile);
              return cdnOkResponse();
            },
            "The attachment changed. Check the current file before you try again.",
          );
          expect(calls).toEqual([
            { filename, linked: initialUrl, method: "PUT" },
            { filename, linked: newerFile.attachmentUrl, method: "DELETE" },
          ]);
          expect(updated).toMatchObject(newerFile);
        });
      }
    });
  },
);
