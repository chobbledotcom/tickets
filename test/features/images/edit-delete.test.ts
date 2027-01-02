import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { getImageUsesForImage } from "#db/images.ts";
import { records } from "#db/record-table.ts";
import { imageRecord } from "#features/images/record.ts";
import { handleRequest } from "#routes";
import type { DeleteVerdict, WriteVerdict } from "#shared/rest/record.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import {
  adminGet,
  expectImageName,
  expectImageSaved,
  expectStorageFilesDeleted,
  formRequest,
  imageBesideListingAndGroup,
  imageNamesForItem,
  imageOnListingAndGroup,
  makeImage,
} from "#test-utils/admin-images.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDeactivatedTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { linkListingImages } from "#test-utils/image-projections.ts";
import {
  withCdnRejecting,
  withStorageDisabled,
  withStorageMock,
} from "#test-utils/mocks.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";
import type { Image } from "#types";

describeWithEnv(
  "admin image edit and delete routes",
  { db: true, storage: "cdn" },
  () => {
    /** POST one image's edit form as the owner: the route's answer and the
     *  session cookie it used. The fields default to the image's own values. */
    const postImageEdit = async (
      image: { altText: string; id: number; name: string },
      fields: [string, string][] = [
        ["name", image.name],
        ["altText", image.altText],
      ],
    ): Promise<{ cookie: string; response: Response }> => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();
      const response = await handleRequest(
        formRequest(
          `/admin/images/${image.id}/edit`,
          [["csrfToken", csrfToken], ...fields],
          cookie,
        ),
      );
      return { cookie, response };
    };

    /** The delete confirmation one image's page POST sends, and its cookie. */
    const deleteRequest = async (
      image: { id: number; name: string },
      confirmIdentifier: string = image.name,
    ): Promise<{ cookie: string; request: Request }> => {
      const cookie = await testCookie();
      const csrfToken = await testCsrfToken();
      return {
        cookie,
        request: mockFormRequest(
          `/admin/images/${image.id}/delete`,
          { confirmIdentifier, csrfToken },
          cookie,
        ),
      };
    };

    /** Run one image delete POST with storage mocked, answering its cookie and
     *  the route's answer. */
    const answerImageDelete = async (
      image: Image,
    ): Promise<{ cookie: string; response: Response }> => {
      const { cookie, request } = await deleteRequest(image);
      let response: Response | undefined;
      await withStorageMock(async () => {
        response = await handleRequest(request);
      });
      return { cookie, response: response! };
    };

    /** Assert one page write's answer: its status, or its refusal flash. */
    const expectWriteAnswer = async (
      path: string,
      cookie: string,
      response: Response,
      expected: { status: number } | { flash: string },
    ): Promise<void> => {
      if ("status" in expected) {
        expect(response.status).toBe(expected.status);
        return;
      }
      await expectFlashRedirect(path, expected.flash, false, cookie)(response);
    };

    /** Assert one image page write's answer when the record's command answers
     *  `verdict`: its 404, or its refusal flash. */
    const expectImageWriteAnswer = async (
      imageName: string,
      write: "remove" | "update",
      verdict: DeleteVerdict | WriteVerdict<Image>,
      expected: { status: number } | { flash: string },
    ): Promise<void> => {
      const image = await makeImage(imageName);
      using _write = stub(imageRecord, write, () =>
        Promise.resolve(verdict as never),
      );
      const path = `/admin/images/${image.id}/${write === "update" ? "edit" : "delete"}`;
      const answer =
        write === "update"
          ? await postImageEdit(image)
          : await answerImageDelete(image);
      await expectWriteAnswer(path, answer.cookie, answer.response, expected);
      await expectImageName(image.id, imageName);
    };

    it("answers the record's vanished or refused image writes", async () => {
      const cases = [
        {
          expected: { status: 404 },
          name: "Vanished",
          verdict: { kind: "not-found" as const },
        },
        {
          expected: { flash: "The image refused the change" },
          name: "Refused",
          verdict: {
            kind: "refused" as const,
            message: "The image refused the change",
          },
        },
      ];

      for (const { expected, name, verdict } of cases) {
        for (const write of ["update", "remove"] as const) {
          await expectImageWriteAnswer(name, write, verdict, expected);
        }
      }
    });

    describe("GET /admin/images/:id/edit", () => {
      it("renders selected listing and group links", async () => {
        const { group, image, listing } = await imageOnListingAndGroup(
          "Shared",
          "Image listing",
          "Image group",
        );

        await expectHtmlResponse(
          await adminGet(`/admin/images/${image.id}/edit`),
          200,
          "Edit Shared",
          "<h2>Linked items</h2>",
          "This image is linked to 2 items.",
          "<legend>Listings</legend>",
          "<legend>Groups</legend>",
          `checked name="imageItems" type="checkbox" value="listing:${listing.id}"`,
          // Groups have no deactivated state, so a group is never muted.
          `<label><input checked name="imageItems" type="checkbox" value="group:${group.id}"`,
        );
      });

      it("answers the modal view with the edit body alone", async () => {
        const image = await makeImage("Modal body");

        const body = await (
          await adminGet(`/admin/images/${image.id}/edit?modal=1`)
        ).text();

        // The modal shows the same form the full page carries.
        assertStringIncludes(
          body,
          `<form action="/admin/images/${image.id}/edit" autocomplete="off" method="POST">`,
        );
        assertStringIncludes(body, 'name="csrfToken"');
        assertStringIncludes(body, '<div class="image-library-preview">');
        assertStringIncludes(body, "<legend>Edit Modal body</legend>");
        expect(body).not.toMatch(/<html\b|<h1\b|<title\b|admin-nav/);
      });

      it("lists a deactivated listing muted at the end of its row", async () => {
        const image = await makeImage("Fading");
        const retired = await createDeactivatedTestListing({
          name: "Retired listing",
        });
        const live = await createTestListing({ name: "Live listing" });

        const response = await adminGet(`/admin/images/${image.id}/edit`);
        expect(response.status).toBe(200);
        const html = await response.text();
        assertStringIncludes(html, "<legend>Listings</legend>");
        const liveIndex = html.indexOf(`value="listing:${live.id}"`);
        const retiredIndex = html.indexOf(
          `<label class="muted"><input name="imageItems" type="checkbox" value="listing:${retired.id}"`,
        );
        expect(liveIndex).toBeGreaterThan(-1);
        expect(retiredIndex).toBeGreaterThan(liveIndex);
      });

      it("redirects away from edit when storage is disabled", async () => {
        const image = await makeImage("Disabled edit");

        await withStorageDisabled(async () => {
          const response = await adminGet(`/admin/images/${image.id}/edit`);
          await expectFlashRedirect(
            "/admin/images",
            "File storage is not configured.",
            false,
          )(response);
        });
      });

      it("redirects a delete-pending image straight to the library when storage is disabled", async () => {
        const image = await makeImage("Pending disabled");
        const { request } = await deleteRequest(image);
        await withCdnRejecting(new Error("delete down"), async () => {
          await handleRequest(request);
        });

        await withStorageDisabled(async () => {
          const response = await adminGet(`/admin/images/${image.id}/edit`);
          await expectFlashRedirect(
            "/admin/images",
            "File storage is not configured.",
            false,
          )(response);
        });
      });
    });

    describe("POST /admin/images/:id/edit", () => {
      it("rejects empty image names", async () => {
        const image = await makeImage("Named");
        const { cookie, response } = await postImageEdit(image, [
          ["name", ""],
          ["altText", "Still invalid"],
        ]);

        await expectFlashRedirect(
          `/admin/images/${image.id}/edit`,
          "Image name is required",
          false,
          cookie,
        )(response);
        await expectImageName(image.id, "Named");
      });

      it("updates image metadata and linked items", async () => {
        const { group, image, listing } = await imageBesideListingAndGroup(
          "Original",
          "Editable listing",
          "Editable group",
        );
        const { cookie, response } = await postImageEdit(image, [
          ["name", "Updated"],
          ["altText", "Updated alt"],
          ["imageItems", `listing:${listing.id}`],
          ["imageItems", `group:${group.id}`],
          // A record deleted after the page loaded gets no link.
          ["imageItems", "listing:99999"],
        ]);

        await expectImageSaved({ cookie, response }, listing, ["Updated"]);
        expect(await records.images.find(image.id)).toMatchObject({
          altText: "Updated alt",
          name: "Updated",
        });
        expect(await imageNamesForItem("group", group.id)).toEqual(["Updated"]);
        // The deleted entry must not create a link.
        expect(
          (await getImageUsesForImage(image.id)).map(
            ({ itemId, itemType }) => `${itemType}:${itemId}`,
          ),
        ).toEqual([`group:${group.id}`, `listing:${listing.id}`]);
        assertArrayIncludes(await activityMessages(), [
          "Image 'Updated' updated",
        ]);
      });

      it("rejects malformed linked item values", async () => {
        const { group, image, listing } = await imageBesideListingAndGroup(
          "Original",
          "Editable listing",
          "Editable group",
        );
        for (const bad of ["not-an-item", "bogus:12", "listing:0"]) {
          const { cookie, response } = await postImageEdit(image, [
            ["name", "Updated"],
            ["altText", "Updated alt"],
            ["imageItems", `listing:${listing.id}`],
            ["imageItems", `group:${group.id}`],
            ["imageItems", bad],
          ]);

          await expectFlashRedirect(
            `/admin/images/${image.id}/edit`,
            "Invalid item link target",
            false,
            cookie,
          )(response);
        }
        await expectImageName(image.id, "Original");
        expect(await getImageUsesForImage(image.id)).toEqual([]);
      });

      it("keeps an existing item image order during metadata-only saves", async () => {
        const listing = await createTestListing({
          name: "Stable edit listing",
        });
        const image = await makeImage("Original first");
        const trailing = await makeImage("Original trailing");
        await linkListingImages(listing.id, [image.id, trailing.id]);
        const { cookie, response } = await postImageEdit(image, [
          ["name", "Renamed first"],
          ["altText", "Updated alt"],
          ["imageItems", `listing:${listing.id}`],
        ]);

        await expectImageSaved({ cookie, response }, listing, [
          "Renamed first",
          "Original trailing",
        ]);
      });

      it("rejects direct metadata saves when storage is disabled", async () => {
        const image = await makeImage("Storage-off edit");

        await withStorageDisabled(async () => {
          const { cookie, response } = await postImageEdit(image, [
            ["name", "Should not save"],
            ["altText", "Should not save"],
          ]);
          await expectFlashRedirect(
            "/admin/images",
            "File storage is not configured.",
            false,
            cookie,
          )(response);
        });
        await expectImageName(image.id, "Storage-off edit");
      });
    });

    describe("POST /admin/images/:id/delete", () => {
      it("redirects away from delete confirmation when storage is disabled", async () => {
        const image = await makeImage("Disabled delete");

        await withStorageDisabled(async () => {
          const response = await adminGet(`/admin/images/${image.id}/delete`);
          await expectFlashRedirect(
            "/admin/images",
            "File storage is not configured.",
            false,
          )(response);
        });
      });

      it("rejects direct deletes when storage is disabled", async () => {
        const image = await makeImage("Storage-off delete");
        const { cookie, request } = await deleteRequest(image);

        await withStorageDisabled(async () => {
          const response = await handleRequest(request);
          await expectFlashRedirect(
            "/admin/images",
            "File storage is not configured.",
            false,
            cookie,
          )(response);
        });
        await expectImageName(image.id, "Storage-off delete");
      });

      it("requires the image name, then deletes storage files and image rows", async () => {
        const image = await makeImage("Discard");
        const mismatchRequest = await deleteRequest(image, "wrong");

        const mismatch = await handleRequest(mismatchRequest.request);
        await expectFlashRedirect(
          `/admin/images/${image.id}/delete`,
          "Confirmation did not match the image name",
          false,
          mismatchRequest.cookie,
        )(mismatch);
        await expectImageName(image.id, "Discard");

        const { request } = await deleteRequest(image);
        await withStorageMock(async (fetchCalls) => {
          const deleted = await handleRequest(request);
          await expectFlashRedirect(
            "/admin/images",
            "Image deleted",
            true,
          )(deleted);
          expectStorageFilesDeleted(fetchCalls, [
            "discard.webp",
            "discard-thumb.webp",
          ]);
        });
        expect(await records.images.find(image.id)).toBeNull();
        assertArrayIncludes(await activityMessages(), [
          "Image 'Discard' deleted",
        ]);
      });

      it("keeps the image row when storage cleanup fails", async () => {
        const image = await makeImage("Storage failure");
        const { cookie, request } = await deleteRequest(image);

        await withCdnRejecting(new Error("delete down"), async () => {
          const response = await handleRequest(request);
          await expectFlashRedirect(
            `/admin/images/${image.id}/delete`,
            "Could not delete the image files from storage. The image was kept so you can try again.",
            false,
            cookie,
          )(response);
        });
        // The record survives so the admin can retry rather than orphaning the
        // stored files under a deleted library entry.
        await expectImageName(image.id, "Storage failure");
      });
    });
  },
);
