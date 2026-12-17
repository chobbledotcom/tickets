/** Black-box regression tests for Slice C: pool membership, kit link, and
 *  listing-link edit impact previews, confirmation, and drift recheck. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { CatalogImpactConflictSchema } from "#shared/stock/forecast/catalog-impact.ts";
import { ApproveStockPlanResponseSchema } from "#shared/stock/plan/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { addListing } from "#test/blackbox/seed.ts";
import {
  addPool,
  FORECAST_API,
  hire,
  linkPoolListing,
  POOLS_LIST,
  POOLS_PATH,
  readForecast,
  SAT,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { changeItem, LIST, PATH } from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const THU = parseDateStringOrThrow("2026-12-17", "thu");

describeWithEnv("blackbox > stock catalog edit impact", { db: true }, () => {
  it("keeps an extra speaker separate from assigned stock on the order, forecast, review and approval", async () => {
    using _clock = new FakeTime(`${THU}T10:00:00.000Z`);
    const room = await hire("Pair of speakers");
    const { api, app, daily } = room;
    const pool = await addPool(api, "Stage speakers");
    const first = await room.unit("LEFT", { pool_id: pool.id });
    const second = await room.unit("RIGHT", { pool_id: pool.id });
    const other = await room.unit("OTHER");
    await linkPoolListing(api, pool.id, daily.id, 2);
    const line = await room.book("Alice", SAT);
    await room.reserve(line, first);
    await room.reserve(line, other);

    const progress = async (allocated: number) => {
      const tab = await app.get(`${line.path}/stock`);
      expectIncludesAll(tab.html, [
        t("stock.allocation.requirement_progress", {
          allocated,
          name: pool.name,
          required: 2,
        }),
        t("stock.handover.extra", { count: 1, sku: other.sku }),
      ]);
    };
    await progress(1);
    const forecast = () => readForecast(api, `?from=${SAT}&to=${SAT}`);
    const before = await forecast();
    expect(before.days[0]?.resources).toMatchObject([
      { allocated: 1, id: pool.id, kind: "pool", needed: 2, unassigned: 1 },
    ]);
    const [group] = before.plan_groups;
    const picks = [
      {
        listing_attendee_id: line.listingAttendeeId,
        quantity: 1,
        stock_item_id: second.id,
      },
    ];
    expect(group?.result).toEqual({ kind: "suggested", picks });
    const approved = wireAnswer(
      await api.post(`${FORECAST_API}/approve`, {
        booking_ids: [line.listingAttendeeId],
        idempotency_key: "complete-speaker-pair",
        picks,
        review: group?.review,
      }),
      ApproveStockPlanResponseSchema,
      201,
    );
    expect(approved.allocations).toMatchObject([
      { ...picks[0], status: "reserved" },
    ]);
    await progress(2);
    const after = await forecast();
    expect(after.plan_groups).toEqual([]);
    expect(after.days[0]?.resources).toMatchObject([
      { allocated: 2, id: pool.id, kind: "pool", needed: 2, unassigned: 0 },
    ]);

    const preview = await api.put(
      `${POOLS_PATH}/${pool.id}/listings/${daily.id}`,
      {
        quantity_required: 1,
      },
    );
    const impact = wireAnswer(preview, CatalogImpactConflictSchema, 409);
    expect(impact.affected_orders).toMatchObject([
      {
        changes: [
          {
            after_allocated: 1,
            after_required: 1,
            before_allocated: 2,
            before_required: 2,
            resource_id: pool.id,
            resource_kind: "pool",
          },
        ],
        listing_attendee_id: line.listingAttendeeId,
      },
    ]);
    expect(await room.list()).toHaveLength(3);
  });

  it("previews, rechecks drift, and applies pool membership edits via HTML and API without moving existing assignments", async () => {
    using _clock = new FakeTime(`${THU}T10:00:00.000Z`);
    const room = await hire("Pool Hire");
    const pool = await addPool(room.api, "Speakers");
    const spkA = await room.unit("SPK-A", {
      name: "Speaker A",
      pool_id: pool.id,
    });
    await linkPoolListing(room.api, pool.id, room.daily.id, 1);

    const alice = await room.book("Alice", SAT);
    const alloc = await room.reserve(alice, spkA);
    const liveA = await room.current(spkA);

    // HTML edit removing SPK-A from the pool shows 409 impact preview and writes nothing.
    const preview = await room.app.submit(`${LIST}/${spkA.id}/edit`, {
      poolId: "",
    });
    expect(preview.status).toBe(409);
    expect(preview.html).toContain(t("stock.impact.heading"));
    expect(preview.html).toContain("Alice");
    expect(preview.html).toContain(t("stock.impact.apply_action"));
    expect(preview.html).toContain(t("stock.impact.cancel_action"));
    expect((await room.current(spkA)).pool_id).toBe(pool.id);

    const apiBlocked = await changeItem(room.api, spkA.id, {
      pool_id: null,
      revision: liveA.revision,
    });
    const apiConflict = wireAnswer(
      apiBlocked,
      CatalogImpactConflictSchema,
      409,
    );
    expect(apiConflict.affected_orders).toHaveLength(1);
    expect(apiConflict.affected_orders[0]?.changes[0]).toMatchObject({
      after_allocated: 0,
      before_allocated: 1,
      resource_id: pool.id,
      resource_kind: "pool",
    });

    // Confirming the rendered HTML confirmation form applies the change and keeps
    // Alice's existing assignment on SPK-A (never silently moves it).
    const applied = await room.app.submitPage(
      preview,
      `${LIST}/${spkA.id}/edit`,
    );
    expect(applied.status).toBe(302);
    expect((await room.current(spkA)).pool_id).toBeNull();
    const afterAllocs = await room.list();
    expect(afterAllocs).toHaveLength(1);
    expect(afterAllocs[0]?.id).toBe(alloc.id);
    expect(afterAllocs[0]?.stock_item_id).toBe(spkA.id);

    // Putting SPK-A back into the pool via API also requires confirmation, detects
    // stale token, and commits with the fresh token.
    const revAfter = (await room.current(spkA)).revision;
    const putBackStale = await changeItem(room.api, spkA.id, {
      confirm_impact: "stale-token",
      pool_id: pool.id,
      revision: revAfter,
    });
    const staleConflict = wireAnswer(
      putBackStale,
      CatalogImpactConflictSchema,
      409,
    );
    expect(staleConflict.error).toBe(t("stock.impact.error.changed"));
    const putBackOk = await changeItem(room.api, spkA.id, {
      confirm_impact: staleConflict.confirm_impact,
      pool_id: pool.id,
      revision: revAfter,
    });
    expect(putBackOk.status).toBe(200);
  });

  it("guards required kit link updates and detaches, and pool-listing detaches, with before/after confirmation", async () => {
    using _clock = new FakeTime(`${THU}T10:00:00.000Z`);
    const room = await hire("Kit Hire");
    const pool = await addPool(room.api, "Speakers");
    const spkA = await room.unit("SPK-A", {
      name: "Speaker A",
      pool_id: pool.id,
    });
    const cables = await room.bulk("CBL-01", 10, { name: "Power Cables" });
    await room.requireAccessory(spkA, cables, 2);
    await linkPoolListing(room.api, pool.id, room.daily.id, 1);

    await room.book("Alice", SAT);

    // API kit quantity increase (2 -> 4) returns 409 with exact before/after diff.
    const kitPreview = await room.api.put(
      `${PATH}/${spkA.id}/accessories/${cables.id}`,
      { quantity_required: 4 },
    );
    const kitConflict = wireAnswer(
      kitPreview,
      CatalogImpactConflictSchema,
      409,
    );
    expect(kitConflict.affected_orders[0]?.changes).toEqual([
      {
        after_allocated: 0,
        after_required: 4,
        before_allocated: 0,
        before_required: 2,
        resource_id: cables.id,
        resource_kind: "item",
        resource_name: "CBL-01 — Power Cables",
      },
    ]);
    const kitConfirmed = await room.api.put(
      `${PATH}/${spkA.id}/accessories/${cables.id}`,
      {
        confirm_impact: kitConflict.confirm_impact,
        quantity_required: 4,
      },
    );
    expect(kitConfirmed.status).toBe(200);

    // API kit detach requires confirmation when active orders depend on the kit.
    const detachBlocked = await room.api.del(
      `${PATH}/${spkA.id}/accessories/${cables.id}`,
      { confirm_identifier: cables.name },
    );
    const detachConflict = wireAnswer(
      detachBlocked,
      CatalogImpactConflictSchema,
      409,
    );
    const detachOk = await room.api.del(
      `${PATH}/${spkA.id}/accessories/${cables.id}`,
      {
        confirm_identifier: cables.name,
        confirm_impact: detachConflict.confirm_impact,
      },
    );
    expect(detachOk.status).toBe(200);

    // HTML kit attach back with requiredInKit=1 previews impact and confirms.
    const itemPage = await room.app.get(`${LIST}/${spkA.id}`);
    const htmlAttachPreview = await room.app.submitPage(
      itemPage,
      `${LIST}/${spkA.id}/accessories`,
      {
        accessoryItemId: String(cables.id),
        quantityRequired: "2",
        requiredInKit: "true",
      },
    );
    expect(htmlAttachPreview.status).toBe(409);
    expect(htmlAttachPreview.html).toContain("Alice");
    const htmlAttachOk = await room.app.submitPage(
      htmlAttachPreview,
      `${LIST}/${spkA.id}/accessories`,
    );
    expect(htmlAttachOk.status).toBe(302);

    // HTML pool-listing detach previews impact, detects drift if another order arrives, then confirms.
    const poolPage = await room.app.get(`${POOLS_LIST}/${pool.id}`);
    const poolDetachAction = `${POOLS_LIST}/${pool.id}/listings/${room.daily.id}/detach`;
    const poolDetachPreview = await room.app.submitPage(
      poolPage,
      poolDetachAction,
    );
    expect(poolDetachPreview.status).toBe(409);
    expect(poolDetachPreview.html).toContain("Alice");

    // Drift: Bob books the same listing before confirmation -> stale token refused with fresh preview!
    await room.book("Bob", SAT);
    const driftedDetach = await room.app.submitPage(
      poolDetachPreview,
      poolDetachAction,
    );
    expect(driftedDetach.status).toBe(409);
    expect(driftedDetach.html).toContain(t("stock.impact.error.changed"));
    expect(driftedDetach.html).toContain("Bob");
    const poolDetachOk = await room.app.submitPage(
      driftedDetach,
      poolDetachAction,
    );
    expect(poolDetachOk.status).toBe(302);
    expect(
      (await room.api.get(`${POOLS_PATH}/${pool.id}/listings`)).body,
    ).toEqual({ listings: [] });

    // Undated standard-listing booking also renders "Undated" on the HTML impact confirmation page.
    const undatedListing = await addListing(room.api, {
      listing_type: "standard",
      max_attendees: 10,
      max_quantity: 5,
      name: "Open Hire",
    });
    await linkPoolListing(room.api, pool.id, undatedListing.id, 1);
    await room.api.post("/api/admin/attendees", {
      email: "undated@example.test",
      lines: [{ listingId: undatedListing.id, quantity: 1 }],
      name: "Undated Eve",
    });
    const undatedPoolPage = await room.app.get(`${POOLS_LIST}/${pool.id}`);
    const undatedPreview = await room.app.submitPage(
      undatedPoolPage,
      `${POOLS_LIST}/${pool.id}/listings/${undatedListing.id}/detach`,
    );
    expect(undatedPreview.status).toBe(409);
    expect(undatedPreview.html).toContain(t("stock.allocation.undated"));

    // Submitting a stale HTML item edit after the item was deleted returns 404.
    const gone = await room.unit("GONE-01", { name: "Temporary Item" });
    const goneEdit = await room.app.get(`/admin/stock/items/${gone.id}/edit`);
    await room.itemEvent(gone, "retire");
    expect(
      await room.api.statusOf("DELETE", `/api/admin/stock-items/${gone.id}`, {
        confirm_identifier: gone.name,
      }),
    ).toBe(200);
    expect(
      (
        await room.app.submitPage(
          goneEdit,
          `/admin/stock/items/${gone.id}/edit`,
        )
      ).status,
    ).toBe(404);
  });
});
