import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getAllListings } from "#db/listings/records.ts";
import { handleRequest } from "#routes";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { PDF_BYTES } from "#test-utils/factories.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { withCdnRejecting, withStorageMock } from "#test-utils/mocks.ts";
import { mockMultipartRequest } from "#test-utils/request.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";
import { makeTestPng } from "#test-utils/test-image.ts";
import type { ListingWithCount } from "#types";

/** Shared form fields for creating a new listing via POST /admin/listing */
const newListingFormFields = (
  csrfToken: string,
  name: string,
): TestFormValues => ({
  bookableDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
  closesAtDate: "",
  closesAtTime: "",
  csrfToken,
  dateDate: "",
  dateTime: "",
  description: "",
  durationDays: "1",
  fields: ["email"],
  listingType: "standard",
  location: "",
  maxAttendees: "50",
  maximumDaysAfter: "90",
  maxPrice: "100.00",
  maxQuantity: "1",
  minimumDaysBefore: "1",
  minQuantity: "1",
  name,
  thankYouUrl: "",
  unitPrice: "0",
  webhookUrl: "",
});

/** Look up the listing after the request, even when the file fails. */
const createListingWithFile = async (
  cookie: string,
  csrfToken: string,
  listingName: string,
  fieldName: "image" | "attachment",
  file: { name: string; data: Uint8Array; contentType: string },
): Promise<{ created: ListingWithCount | undefined; response: Response }> => {
  const response = await handleRequest(
    mockMultipartRequest(
      "/admin/listing",
      newListingFormFields(csrfToken, listingName),
      cookie,
      { fieldName, ...file },
    ),
  );
  const listings = await getAllListings();
  const created = listings.find((e) => e.name === listingName);
  return { created, response };
};

describeWithEnv(
  "server images > create",
  {
    db: true,
    env: {
      STORAGE_ZONE_KEY: "testkey",
      STORAGE_ZONE_NAME: "testzone",
    },
  },
  () => {
    describe("POST /admin/listing (stray image upload field)", () => {
      it("ignores image when creating a new listing", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        await withStorageMock(async () => {
          const { created, response } = await createListingWithFile(
            cookie,
            csrfToken,
            "Image Test Listing",
            "image",
            {
              contentType: "image/png",
              data: await makeTestPng(80, 60),
              name: "photo.png",
            },
          );
          expect(response.status).toBe(303);
          expect(created?.imageUrl).toBe("");
          expect(created?.imageThumbUrl).toBe("");
        });
      });

      it("does not validate ignored image field when creating listing", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        await withStorageMock(async () => {
          const { created, response } = await createListingWithFile(
            cookie,
            csrfToken,
            "Bad Image Listing",
            "image",
            {
              contentType: "application/pdf",
              data: PDF_BYTES,
              name: "test.pdf",
            },
          );
          expect(response.status).toBe(303);
          expect(created?.imageUrl).toBe("");
        });
      });
    });

    describe("POST /admin/listing (attachment upload via create form)", () => {
      it("does not create a listing for an oversized file", async () => {
        await withStorageMock(async (calls) => {
          const before = await getAllListings();
          const { response } = await createListingWithFile(
            await testCookie(),
            await testCsrfToken(),
            "Oversized leaflet",
            "attachment",
            {
              contentType: "application/pdf",
              data: new Uint8Array(25 * 1024 * 1024 + 1),
              name: "leaflet.pdf",
            },
          );
          await expectFormError(
            response,
            "Attachment exceeds the 25MB size limit",
            413,
          );
          expect(await getAllListings()).toEqual(before);
          expect(calls).toEqual([]);
        });
      });

      it("opens the saved listing when the upload fails", async () => {
        await withCdnRejecting(new Error("Private storage path"), async () => {
          const { created, response } = await createListingWithFile(
            await testCookie(),
            await testCsrfToken(),
            "Saved without leaflet",
            "attachment",
            {
              contentType: "application/pdf",
              data: PDF_BYTES,
              name: "info.pdf",
            },
          );
          expect(created?.attachmentUrl).toBe("");
          expectRedirectWithFlash(
            `/admin/listing/${created?.id}`,
            "Listing created. Attachment upload failed. Upload the file from this listing.",
            false,
          )(response);
        });
      });

      it("uploads attachment when creating a new listing", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();

        await withStorageMock(async () => {
          const { created, response } = await createListingWithFile(
            cookie,
            csrfToken,
            "Attachment Listing",
            "attachment",
            {
              contentType: "application/pdf",
              data: PDF_BYTES,
              name: "info.pdf",
            },
          );
          await expectFlashRedirect("/admin", "Listing created")(response);
          expect(created?.attachmentUrl).toMatch(/info\.pdf$/);
          expect(created?.attachmentName).toBe("info.pdf");
        });
      });
    });
  },
);
