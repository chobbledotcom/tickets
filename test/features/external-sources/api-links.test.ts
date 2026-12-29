/**
 * The external source link routes: which record kinds a link takes, the two
 * checks a write makes, the filters a read takes, and the confirmed delete.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { HYBRID_PREFIX } from "#crypto/hybrid.ts";
import { queryOne } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  assertJson,
  expectApiError,
  expectApiErrorIncludes,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  addListing,
  createLink,
  createSource,
  linkPath,
  linksPath,
} from "#test-utils/external-sources.ts";
import { laggingReplica, runWrite } from "#test-utils/raw-db.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import { apiRequest } from "#test-utils/session.ts";
import { featureSetting, useSetting } from "#test-utils/settings.ts";

describeWithEnv("Admin API - External source links", { db: true }, () => {
  useSetting(featureSetting("externalSources"));

  /** One source holding two links, one per listing. */
  const linkTwoRecords = async (): Promise<{
    sourceId: number;
    first: number;
    second: number;
  }> => {
    const created = await createSource();
    const first = await addListing("Watercolour day");
    const second = await addListing("Pottery day");
    const sourceId = Number(created.source.id);
    await createLink(sourceId, {
      external_id: "INV-1",
      link_id: first.id,
      link_type: "listing",
    });
    await createLink(sourceId, {
      external_id: "INV-2",
      link_id: second.id,
      link_type: "listing",
    });
    return { first: first.id, second: second.id, sourceId };
  };

  const externalIds = (links: { external_id: string }[]): string[] =>
    links.map((link) => link.external_id);

  /** One link body that points at a listing. */
  const listingLink = (externalId: string, linkId: number) => ({
    external_id: externalId,
    link_id: linkId,
    link_type: "listing",
  });

  /** One write to a link route. */
  const sendLink = (
    method: "POST" | "PUT",
    path: string,
    body: Record<string, unknown>,
  ) => apiRequest(path, { body, method });

  const expectWrongReference = (path: string, reference: string) =>
    expectApiErrorIncludes(
      apiRequest(path, {
        body: { confirm_identifier: reference },
        method: "DELETE",
      }),
      400,
      "Link reference does not match",
    );

  /** A fresh source with one listing linked under `externalId`. */
  const linkedListing = async (externalId: string) => {
    const sourceId = await newSourceId();
    const listing = await addListing();
    const link = await createLink(
      sourceId,
      listingLink(externalId, listing.id),
    );
    return { link, listing, sourceId };
  };

  /** A fresh source's id, for the routes that only need one to exist. */
  const newSourceId = async (): Promise<number> =>
    Number((await createSource()).source.id);

  describe("POST /api/admin/external-sources/:sourceId/links", () => {
    it("links a record and answers with its opened external id", async () => {
      const { link, listing, sourceId } = await linkedListing("INV-1001");

      expect(link.link).toEqual(
        expect.objectContaining({
          external_id: "INV-1001",
          link_id: listing.id,
          link_type: "listing",
          source_id: sourceId,
        }),
      );
      expect(link.link).not.toHaveProperty("external_id_index");

      const stored = await queryOne<{ external_id: string }>(
        sql`SELECT external_id FROM external_source_links WHERE id = ${Number(link.link.id)}`,
      );
      expect(stored!.external_id.startsWith(HYBRID_PREFIX)).toBe(true);
    });

    it("refuses a body it cannot link", async () => {
      const sourceId = await newSourceId();
      const notAnId = "link_id must be a whole number of 1 or more";
      const cases: [Record<string, unknown>, string][] = [
        [listingLink("INV-404", 999_999), "No listing has id 999999"],
        [
          { external_id: "REVIEW-404", link_id: 999_999, link_type: "review" },
          "No review has id 999999",
        ],
        [
          { external_id: "X", link_id: 7, link_type: "invoice" },
          "link_type must be one of: attendee, listing, group, review",
        ],
        [{ external_id: "X", link_id: 0, link_type: "listing" }, notAnId],
        [{ external_id: "X", link_id: "7", link_type: "listing" }, notAnId],
        [
          { ...listingLink("X", 7), exclusive_target: "true" },
          "exclusive_target must be true or false",
        ],
      ];
      for (const [body, error] of cases) {
        await expectApiError(
          sendLink("POST", linksPath(sourceId), body),
          400,
          error,
        );
      }
    });

    it("allows only one exclusive claim across sources with the same name", async () => {
      const first = await newSourceId();
      const second = await newSourceId();
      const listing = await addListing();
      const claim = (sourceId: number, externalId: string) =>
        sendLink("POST", linksPath(sourceId), {
          ...listingLink(externalId, listing.id),
          exclusive_target: true,
        });
      const results = await Promise.all([
        claim(first, "A"),
        claim(second, "B"),
      ]);
      expect(results.map((result) => result.status).toSorted()).toEqual([
        201, 409,
      ]);
      const linked = await Promise.all(
        [first, second].map((id) =>
          assertJson<{ links: { external_id: string }[] }>(
            apiRequest(linksPath(id)),
            200,
          ),
        ),
      );
      const winner = results[0]?.status === 201 ? "A" : "B";
      expect(externalIds(linked.flatMap(({ links }) => links))).toEqual([
        winner,
      ]);
      const ordinary = await createLink(first, listingLink("C", listing.id));
      expect(ordinary.link.external_id).toBe("C");
    });

    it("refuses the same record twice with one external id", async () => {
      const sourceId = await newSourceId();
      const listing = await addListing();
      await createLink(sourceId, listingLink("INV-1001", listing.id));

      await expectApiError(
        sendLink(
          "POST",
          linksPath(sourceId),
          listingLink("INV-1001", listing.id),
        ),
        409,
        `This source already links that external id to listing ${listing.id}`,
      );
    });

    it("refuses a second record under one external id and names the first", async () => {
      const created = await createSource();
      const sourceId = Number(created.source.id);
      const first = await addListing("Watercolour day");
      const second = await addListing("Pottery day");
      await createLink(sourceId, listingLink("INV-1001", first.id));

      await expectApiError(
        sendLink(
          "POST",
          linksPath(sourceId),
          listingLink("INV-1001", second.id),
        ),
        409,
        `This source already links that external id to listing ${first.id}`,
      );
      const stored = await assertJson<{ links: { link_id: number }[] }>(
        apiRequest(linksPath(sourceId)),
        200,
      );
      expect(stored.links.map((link) => link.link_id)).toEqual([first.id]);
    });

    it("refuses a second record of another kind under one external id", async () => {
      const created = await createSource();
      const sourceId = Number(created.source.id);
      const listing = await addListing("Watercolour day");
      const group = await createTestGroup({ name: "Bundle" });
      await createLink(sourceId, listingLink("INV-1001", listing.id));

      await expectApiError(
        sendLink("POST", linksPath(sourceId), {
          external_id: "INV-1001",
          link_id: group.id,
          link_type: "group",
        }),
        409,
        `This source already links that external id to listing ${listing.id}`,
      );
    });

    it("refuses a blank or over-long external id", async () => {
      const sourceId = await newSourceId();
      for (const externalId of ["", "x".repeat(251)]) {
        await assertJson(
          sendLink("POST", linksPath(sourceId), listingLink(externalId, 7)),
          400,
          (body) => {
            expect(body.error).toContain("external_id");
          },
        );
      }
    });
  });

  describe("GET /api/admin/external-sources/:sourceId/links", () => {
    it("lists every link of one source", async () => {
      const { sourceId } = await linkTwoRecords();

      await assertJson(apiRequest(linksPath(sourceId)), 200, (body) => {
        expect(externalIds(body.links)).toEqual(["INV-1", "INV-2"]);
      });
    });

    it("finds the link that holds one external id", async () => {
      const { sourceId } = await linkTwoRecords();

      await assertJson(
        apiRequest(`${linksPath(sourceId)}?external_id=%20INV-2%20`),
        200,
        (body) => {
          expect(externalIds(body.links)).toEqual(["INV-2"]);
        },
      );
    });

    it("finds the links of one record", async () => {
      const { second, sourceId } = await linkTwoRecords();

      await assertJson(
        apiRequest(
          `${linksPath(sourceId)}?link_type=listing&link_id=${second}`,
        ),
        200,
        (body) => {
          expect(externalIds(body.links)).toEqual(["INV-2"]);
        },
      );
    });

    it("refuses invalid or mixed link filters", async () => {
      const base = linksPath(await newSourceId());
      const mixed = "Use external_id or link_type and link_id, not both.";
      const cases: [string, string][] = [
        ["external_id=", "external_id is required"],
        ["external_id=%20", "external_id is required"],
        ["external_id=A&external_id=B", "external_id must appear once"],
        ["external_id=A&link_type=invoice", mixed],
        ["external_id=A&link_id=seven", mixed],
        ["link_type=listing&link_id=7&external_id=A", mixed],
        ["link_type=listing", "link_type and link_id go together"],
        [
          "link_type=invoice&link_id=7",
          "link_type must be one of: attendee, listing, group, review",
        ],
        [
          "link_type=listing&link_id=seven",
          "link_id must be a whole number of 1 or more",
        ],
      ];
      for (const [query, error] of cases) {
        await expectApiError(apiRequest(`${base}?${query}`), 400, error);
      }
    });
  });

  describe("PUT /api/admin/external-sources/:sourceId/links/:linkId", () => {
    it("returns the saved link and rejects the old delete text under replica lag", async () => {
      const { link, listing, sourceId } = await linkedListing("INV-1");
      const path = linkPath(sourceId, Number(link.link.id));
      using _lag = laggingReplica();

      const changed = await assertJson(
        sendLink("PUT", path, listingLink("INV-2", listing.id)),
        200,
      );
      expect(changed.link).toEqual({
        ...link.link,
        external_id: "INV-2",
        url: "https://dashboard.stripe.com/invoices/INV-2",
      });
      await expectWrongReference(path, "INV-1");
    });

    it("returns 404 when another request deletes the link before the write", async () => {
      const { link, listing, sourceId } = await linkedListing("INV-1");
      const id = Number(link.link.id);
      const path = linkPath(sourceId, id);
      await expectApiError(
        racedBy(
          () =>
            runWrite(sql`DELETE FROM external_source_links WHERE id = ${id}`),
          () => sendLink("PUT", path, listingLink("INV-2", listing.id)),
        ),
        404,
        "Link not found",
      );
    });

    it("returns 404 for a link of another source", async () => {
      const first = await newSourceId();
      const second = await createSource({
        name: "Imports",
        url_pattern: "https://imports.example/{external_id}",
      });
      const listing = await addListing();
      const link = await createLink(first, listingLink("INV-1", listing.id));

      await expectApiError(
        sendLink(
          "PUT",
          linkPath(Number(second.source.id), Number(link.link.id)),
          listingLink("INV-1", listing.id),
        ),
        404,
        "Link not found",
      );
    });

    it("refuses an external id that another link already holds", async () => {
      const sourceId = await newSourceId();
      const listing = await addListing();
      const other = await addListing("Pottery day");
      await createLink(sourceId, listingLink("INV-1", listing.id));
      const second = await createLink(sourceId, listingLink("INV-2", other.id));

      await expectApiError(
        sendLink(
          "PUT",
          linkPath(sourceId, Number(second.link.id)),
          listingLink("INV-1", other.id),
        ),
        409,
        `This source already links that external id to listing ${listing.id}`,
      );
    });

    it("keeps a link's own external id when it is saved again", async () => {
      const sourceId = await newSourceId();
      const listing = await addListing();
      const link = await createLink(sourceId, listingLink("INV-1", listing.id));

      const saved = await assertJson<{ link: { external_id: string } }>(
        sendLink(
          "PUT",
          linkPath(sourceId, Number(link.link.id)),
          listingLink("INV-1", listing.id),
        ),
        200,
      );
      expect(saved.link.external_id).toBe("INV-1");
    });
  });

  describe("DELETE /api/admin/external-sources/:sourceId/links/:linkId", () => {
    it("needs the exact external id, then deletes the link", async () => {
      const { link, sourceId } = await linkedListing("INV-1");
      const path = linkPath(sourceId, Number(link.link.id));

      await expectWrongReference(path, "INV-2");
      await assertJson(
        apiRequest(path, {
          body: { confirm_identifier: "INV-1" },
          method: "DELETE",
        }),
        200,
        (body) => {
          expect(body).toEqual({ status: "ok" });
        },
      );
      await assertJson(
        apiRequest(path, {
          body: { confirm_identifier: "INV-1" },
          method: "DELETE",
        }),
        404,
      );
    });

    it("deletes a link the other system has not named yet", async () => {
      const created = await createSource();
      const sourceId = Number(created.source.id);
      const listing = await addListing();
      const link = await createLink(sourceId, {
        link_id: listing.id,
        link_type: "listing",
      });
      expect(link.link.external_id).toBe(null);

      await assertJson(
        apiRequest(linkPath(sourceId, Number(link.link.id)), {
          body: { confirm_identifier: `listing ${listing.id}` },
          method: "DELETE",
        }),
        200,
        (body) => {
          expect(body).toEqual({ status: "ok" });
        },
      );
    });
  });
});
