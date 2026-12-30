import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { activityMessages } from "#test-utils/activity-log.ts";
import { putJson } from "#test-utils/api/admin-json.ts";
import { assertJson, expectJsonResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  withDuplicateSaleLocked,
  withExternalLinkClaimedElsewhere,
  withExternalLinkWriteFault,
  withPaymentLegWriteFault,
} from "#test-utils/db-fault.ts";
import { raceAttendeeCreates } from "#test-utils/db-helpers/attendee-atomic-create.ts";
import {
  createBooking,
  rosterAttendeeIds,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createLink,
  createSource,
  linksPath,
  SOURCE_BODY,
} from "#test-utils/external-sources.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { transfersOfKind } from "#test-utils/servicing-ledger.ts";
import { apiRequest } from "#test-utils/session.ts";
import {
  featureSetting,
  useSetting,
  withSetting,
} from "#test-utils/settings.ts";
import { withVirtualBackoff } from "#test-utils/virtual-time.ts";

/** Each fault must leave the external id free for a retry. */
/* jscpd:ignore-start -- static data, not code */
const CREATE_WRITE_FAULTS = [
  {
    externalId: "INV-4",
    fair: "Fault Fair",
    fault: withExternalLinkWriteFault,
    name: "a create whose link write fails",
    refusal: {
      message: expect.stringContaining("external link write refused"),
    },
  },
  {
    externalId: "INV-5",
    fair: "Lost Fair",
    fault: withExternalLinkClaimedElsewhere,
    name: "a create that loses the guarded link write",
    refusal: { name: "ExternalIdTaken" },
  },
  {
    externalId: "INV-6",
    fair: "Payment Fair",
    fault: withPaymentLegWriteFault,
    name: "a create whose payment fails after the sale",
    refusal: {
      message: expect.stringContaining("payment leg write refused"),
    },
  },
] as const;
/* jscpd:ignore-end */

/** One listing and one source, the two things a linked create needs. */
const setup = async (name: string, sourceName = SOURCE_BODY.name) => ({
  listingId: (await createTestListing({ name })).id,
  sourceId: (
    (await createSource({ ...SOURCE_BODY, name: sourceName })).source as {
      id: number;
    }
  ).id,
});

/** One booking that names an external source and the attendee's id there. */
const bookLinked = (
  listingId: number,
  sourceId: number,
  externalId: string,
  extra: Record<string, unknown> = {},
): Promise<Response> =>
  createBooking(listingId, {
    external_id: externalId,
    external_source_id: sourceId,
    ...extra,
  });

/** The source's links for one external id, as the links route answers. */
const linksFor = async (
  sourceId: number,
  externalId: string,
): Promise<Record<string, unknown>[]> =>
  (
    await assertJson(
      apiRequest(
        `${linksPath(sourceId)}?external_id=${encodeURIComponent(externalId)}`,
      ),
      200,
    )
  ).links;

describeWithEnv(
  "Admin API - POST /api/admin/attendees with an external id",
  { db: true },
  () => {
    useSetting(featureSetting("externalSources"));

    it("stores the attendee and its link together", async () => {
      const { listingId, sourceId } = await setup("Linked Fair");
      const created = await assertJson(
        bookLinked(listingId, sourceId, "INV-1"),
        201,
      );
      expect(await linksFor(sourceId, "INV-1")).toMatchObject([
        {
          external_id: "INV-1",
          link_id: created.attendee.id,
          link_type: "attendee",
          source_id: sourceId,
        },
      ]);
    });

    it("a retry with the same external id answers with the stored attendee", async () => {
      const { listingId, sourceId } = await setup("Retry Fair");
      using _lag = laggingReplica();
      const first = await assertJson(
        bookLinked(listingId, sourceId, "INV-2"),
        201,
      );
      const retry = await assertJson(
        bookLinked(listingId, sourceId, "INV-2", { name: "Someone Else" }),
        200,
      );
      expect(retry.attendee.id).toBe(first.attendee.id);
      expect(retry.attendee.name).toBe("Ada Lovelace");
      await assertJson(
        putJson(`/api/admin/attendees/${first.attendee.id}`, {
          name: "Ada King",
        }),
        200,
      );
      const latest = await assertJson(
        bookLinked(listingId, sourceId, "INV-2"),
        200,
      );
      expect(latest.attendee.name).toBe("Ada King");
      expect(await rosterAttendeeIds(listingId)).toEqual([first.attendee.id]);
      expect(await linksFor(sourceId, "INV-2")).toHaveLength(1);
    });

    it("two creates that race under one external id store one attendee", async () => {
      const { listingId, sourceId } = await setup("Race Fair");
      using _lag = laggingReplica();
      const responses = await Promise.all([
        bookLinked(listingId, sourceId, "INV-3"),
        bookLinked(listingId, sourceId, "INV-3"),
      ]);
      const answers = await Promise.all(
        responses.map((response) => response.json()),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 201,
      ]);
      expect(answers[0].attendee.id).toBe(answers[1].attendee.id);
      expect(await rosterAttendeeIds(listingId)).toHaveLength(1);
      expect(await linksFor(sourceId, "INV-3")).toHaveLength(1);
    });

    it("returns the winner even when a duplicate sale would hit a write lock", async () => {
      const { listingId, sourceId } = await setup("Race Fair");
      const earlierActivity = await activityMessages();
      const book = (name: string) =>
        bookLinked(listingId, sourceId, "INV-3", {
          lines: [{ listingId, price: 500, quantity: 1 }],
          name,
        });
      const [winner, loser] = await withDuplicateSaleLocked(() =>
        withVirtualBackoff(() => raceAttendeeCreates(book)),
      );
      const { attendee } = await expectJsonResponse(201)(winner);
      const replay = await expectJsonResponse(200)(loser);
      expect(replay.attendee).toMatchObject({
        id: attendee.id,
        name: "Winner",
      });
      expect(await rosterAttendeeIds(listingId)).toEqual([attendee.id]);
      expect(await linksFor(sourceId, "INV-3")).toMatchObject([
        { link_id: attendee.id, link_type: "attendee" },
      ]);
      expect(await transfersOfKind("sale")).toMatchObject([{ amount: 500 }]);
      expect(await activityMessages()).toEqual([
        `External link 'INV-3' added to '${SOURCE_BODY.name}'`,
        "Customer 'Winner' added via API",
        ...earlierActivity,
      ]);
    });

    it("the same external id at another source is a separate attendee", async () => {
      const first = await setup("Two Sources Fair");
      const secondSource = await setup("Other Fair", "Diary");
      const a = await assertJson(
        bookLinked(first.listingId, first.sourceId, "SHARED"),
        201,
      );
      const b = await assertJson(
        bookLinked(first.listingId, secondSource.sourceId, "SHARED"),
        201,
      );
      expect(b.attendee.id).not.toBe(a.attendee.id);
    });

    for (const {
      externalId,
      fair,
      fault,
      name,
      refusal,
    } of CREATE_WRITE_FAULTS) {
      it(`${name} stores no attendee, and a retry succeeds`, async () => {
        const { listingId, sourceId } = await setup(fair);
        const book = () =>
          bookLinked(listingId, sourceId, externalId, {
            lines: [{ listingId, price: 500, quantity: 1 }],
            payments: [{ amount: 350 }],
            ticketToken: "linked-create-retry",
          });
        await expect(fault(book)).rejects.toMatchObject(refusal);
        expect(await rosterAttendeeIds(listingId)).toEqual([]);
        expect(await linksFor(sourceId, externalId)).toEqual([]);
        expect(await transfersOfKind("sale")).toEqual([]);
        expect(await transfersOfKind("payment")).toEqual([]);

        const retry = await assertJson(book(), 201);
        expect(retry.attendee.remaining_balance).toBe(150);
        expect(await rosterAttendeeIds(listingId)).toEqual([retry.attendee.id]);
        expect(await linksFor(sourceId, externalId)).toHaveLength(1);
      });
    }

    it("an external id that a listing already holds is refused with a 409", async () => {
      const { listingId, sourceId } = await setup("Held Fair");
      await createLink(sourceId, {
        external_id: "INV-7",
        link_id: listingId,
        link_type: "listing",
      });
      const response = await bookLinked(listingId, sourceId, "INV-7");
      expect({
        error: (await response.json()).error,
        status: response.status,
        stored: await rosterAttendeeIds(listingId),
      }).toEqual({
        error: `This source already links that external id to listing ${listingId}`,
        status: 409,
        stored: [],
      });
    });

    it("a create with no external id writes no link", async () => {
      const { listingId, sourceId } = await setup("Plain Fair");
      await assertJson(createBooking(listingId), 201);
      expect(
        (await assertJson(apiRequest(linksPath(sourceId)), 200)).links,
      ).toEqual([]);
    });

    describe("refusals", () => {
      /** Post the body. The answer is the refusal and the attendees stored. */
      const refusal = async (
        body: (sourceId: number) => Record<string, unknown>,
        features = featureSetting("externalSources"),
      ) => {
        const { listingId, sourceId } = await setup("Refusal Fair");
        const response = await withSetting(features, () =>
          createBooking(listingId, body(sourceId)),
        );
        return {
          error: (await response.json()).error,
          status: response.status,
          stored: await rosterAttendeeIds(listingId),
        };
      };

      /** The answer of a refusal that stores nothing. */
      const refusedWith = (status: number, error: string) => ({
        error,
        status,
        stored: [],
      });

      const together = "external_source_id and external_id go together";

      it("an id without a source", async () => {
        expect(await refusal(() => ({ external_id: "INV-5" }))).toEqual(
          refusedWith(400, together),
        );
      });

      it("a source without an id", async () => {
        expect(
          await refusal((sourceId) => ({ external_source_id: sourceId })),
        ).toEqual(refusedWith(400, together));
      });

      it("a source id that is not a whole number", async () => {
        expect(
          await refusal(() => ({
            external_id: "INV-5",
            external_source_id: "1",
          })),
        ).toEqual(
          refusedWith(
            400,
            "external_source_id must be a whole number of 1 or more",
          ),
        );
      });

      it("an empty external id", async () => {
        expect(
          await refusal((sourceId) => ({
            external_id: "",
            external_source_id: sourceId,
          })),
        ).toEqual(refusedWith(400, "external_id is required"));
      });

      it("an external id that is too long", async () => {
        expect(
          await refusal((sourceId) => ({
            external_id: "x".repeat(251),
            external_source_id: sourceId,
          })),
        ).toEqual(
          refusedWith(400, "external_id must be 250 characters or fewer"),
        );
      });

      it("a source that does not exist", async () => {
        expect(
          await refusal(() => ({
            external_id: "INV-5",
            external_source_id: 9999,
          })),
        ).toEqual(refusedWith(400, "Unknown external source"));
      });

      it("answers 403 while the external sources feature is off", async () => {
        expect(
          await refusal(
            (sourceId) => ({
              external_id: "INV-6",
              external_source_id: sourceId,
            }),
            featureSetting(),
          ),
        ).toEqual(
          refusedWith(
            403,
            "The external sources feature is disabled. Turn it on in Settings, then try again.",
          ),
        );
      });
    });
  },
);
