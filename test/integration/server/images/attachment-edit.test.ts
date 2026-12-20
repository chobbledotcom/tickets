import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getListingWithCount, updateListing } from "#db/listings/records.ts";
import { handleRequest } from "#routes";
import { toMajorUnits } from "#shared/currency.ts";
import { runWithStorageConfig } from "#shared/storage.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { PDF_BYTES } from "#test-utils/factories.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { TEST_STORAGE_ZONE } from "#test-utils/internal.ts";
import {
  installUrlHandler,
  withFetchMock,
  withStorageDisabled,
  withStorageMock,
} from "#test-utils/mocks.ts";
import { mockMultipartRequest } from "#test-utils/request.ts";
import { setupListingAndLogin } from "#test-utils/session.ts";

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
  ): Promise<Response> => {
    const fields = await editFormData(listingId, csrfToken);
    return handleRequest(
      mockMultipartRequest(`/admin/listing/${listingId}/edit`, fields, cookie, {
        fieldName,
        ...file,
      }),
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
              await expectFormError(
                response,
                "Listing updated but: File storage is not configured.",
                503,
              );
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

      it("rejects oversized attachment", async () => {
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
          );
          await expectFormError(response, "25MB", 413);
          const updated = await getListingWithCount(listing.id);
          expect(updated?.attachmentUrl).toBe("");
        });
      });

      it("deletes old attachment when uploading new one", async () => {
        const { listing, cookie, csrfToken } = await setupListingAndLogin();
        await updateListing(listing.id, {
          attachmentName: "old.pdf",
          attachmentUrl: "old-file.pdf",
        });

        await withStorageMock(async (fetchCalls) => {
          const response = await submitEditAttachment(
            listing.id,
            cookie,
            csrfToken,
            {
              contentType: "application/pdf",
              data: PDF_BYTES,
              name: "new.pdf",
            },
          );
          expect(response.status).toBe(303);

          const deleteCall = fetchCalls.find((url) =>
            url.includes("old-file.pdf"),
          );
          expect(deleteCall).not.toBe(undefined);
        });
      });

      it("reports error when attachment upload fails", async () => {
        const { listing, cookie, csrfToken } = await setupListingAndLogin();

        await runWithStorageConfig(TEST_STORAGE_ZONE, () =>
          withFetchMock(async (originalFetch) => {
            installUrlHandler(originalFetch, () =>
              Promise.reject(new Error("CDN unreachable")),
            );

            const response = await submitEditGuidePdf(
              listing.id,
              cookie,
              csrfToken,
            );
            await expectFormError(response, "upload failed", 502);
          }),
        );
      });
    });
  },
);
