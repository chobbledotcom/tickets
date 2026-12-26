import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import {
  expectLossConflict,
  expectReviewConflict,
  handoverPath,
  lossPreviewPath,
  markLostPath,
  previewLoss,
  reserveClaim,
} from "#test/blackbox/admin-api/stock-loss.ts";
import {
  cancelPath,
  list,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import { createSessionApi, expectApiError } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { formToken, toggleFeature } from "#test/blackbox/settings.ts";
import { disableBeforeWrite } from "#test/blackbox/stock/holds.ts";
import {
  addItem,
  historyOf,
  itemBody,
  PATH,
  savedItem,
} from "#test/blackbox/stock/items.ts";
import { unitBooking } from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
} from "#test-utils/session.ts";

describeWithEnv(
  "Warehouse loss API refusals",
  { db: true, triggers: true },
  () => {
    it("rejects bulk handover loss, bad tokens, foreign owners, non-checked-out rows, and non-staff callers", async () => {
      using clock = new FakeTime("2026-12-16T10:00:00.000Z");
      const room = await unitBooking();
      const { api, app, bin, id, listing, unit } = room;
      const other = await addItem(api, itemBody(room, { sku: "TENT-02" }));
      const reservedItem = await addItem(
        api,
        itemBody(room, { sku: "TENT-03" }),
      );
      const returnedItem = await addItem(
        api,
        itemBody(room, { sku: "TENT-04" }),
      );
      const cancelledItem = await addItem(
        api,
        itemBody(room, { sku: "TENT-05" }),
      );
      const otherId = await addBooking(api, listing, { name: "Other Owner" });

      const { owner, row: out } = await reserveClaim(api, id, unit.id, 1, true);
      const foreignOut = await reserveClaim(api, otherId, other.id, 1, true);
      const resRow = await reserveClaim(api, id, reservedItem.id, 1, false);
      const retRow = await reserveClaim(api, id, returnedItem.id, 1, true);
      const canRow = await reserveClaim(api, id, cancelledItem.id, 1, false);

      expect(
        (
          await api.post(handoverPath, {
            ...owner,
            action: "return",
            targets: [
              {
                destination: [bin.id, bin.path],
                item_revision: returnedItem.revision + 1,
                reservation_id: retRow.row.id,
                revision: retRow.row.revision,
              },
            ],
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await api.post(cancelPath, {
            ...owner,
            reservation_id: canRow.row.id,
            revision: canRow.row.revision,
          })
        ).status,
      ).toBe(200);

      const beforeHistory = await historyOf(app, unit.id);
      const beforeLog = await activityLogEntries(app);
      const beforeUnit = savedItem(await api.get(`${PATH}/${unit.id}`));

      expect(
        (
          await api.post(handoverPath, {
            ...owner,
            action: "mark_lost",
            targets: [
              {
                item_revision: unit.revision + 1,
                reservation_id: out.id,
                revision: out.revision,
              },
            ],
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await api.post(markLostPath, {
            ...owner,
            reservation_id: out.id,
            revision: out.revision,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await api.post(markLostPath, {
            ...owner,
            preview_token: "  ",
            reservation_id: out.id,
            revision: out.revision,
          })
        ).status,
      ).toBe(400);

      const currentRows = (await list(api, id)).reservations;
      expectReviewConflict(
        await api.post(lossPreviewPath, { ...owner, reservation_id: 999_999 }),
        currentRows,
      );
      expectReviewConflict(
        await api.post(lossPreviewPath, {
          ...foreignOut.owner,
          reservation_id: out.id,
        }),
        (await list(api, otherId)).reservations,
      );
      for (const row of [resRow.row, retRow.row, canRow.row]) {
        expectReviewConflict(
          await api.post(lossPreviewPath, { ...owner, reservation_id: row.id }),
          currentRows,
        );
      }

      const foreign = await previewLoss(
        api,
        foreignOut.owner,
        foreignOut.row.id,
      );
      expectLossConflict(
        await api.post(markLostPath, {
          ...owner,
          preview_token: foreign.preview_token,
          reservation_id: out.id,
          revision: out.revision,
        }),
        "loss_preview_changed",
        currentRows,
      );

      const preview = await previewLoss(api, owner, out.id);
      const csrf = await formToken(app);
      for (const cookie of [
        (await createTestAgentSession()).cookie,
        (await createTestEditorSession()).cookie,
      ]) {
        const denied = createSessionApi(inProcess, cookie, csrf);
        expectApiError(
          await denied.post(lossPreviewPath, {
            ...owner,
            reservation_id: out.id,
          }),
          403,
          "Forbidden",
        );
        expectApiError(
          await denied.post(markLostPath, {
            ...owner,
            preview_token: preview.preview_token,
            reservation_id: out.id,
            revision: out.revision,
          }),
          403,
          "Forbidden",
        );
      }

      expectLossConflict(
        await api.post(markLostPath, {
          ...owner,
          preview_token: preview.preview_token,
          reservation_id: 999_999,
          revision: 1,
        }),
        "refused",
        currentRows,
      );
      expectLossConflict(
        await api.post(markLostPath, {
          ...owner,
          preview_token: preview.preview_token,
          reservation_id: out.id,
          revision: out.revision + 1,
        }),
        "refused",
        currentRows,
      );

      clock.tick(24 * 60 * 60 * 1000);
      expectLossConflict(
        await api.post(markLostPath, {
          ...owner,
          preview_token: preview.preview_token,
          reservation_id: out.id,
          revision: out.revision,
        }),
        "loss_preview_changed",
        currentRows,
      );

      expect(savedItem(await api.get(`${PATH}/${unit.id}`))).toEqual(
        beforeUnit,
      );
      expect(await historyOf(app, unit.id)).toEqual(beforeHistory);
      expect(await activityLogEntries(app)).toEqual(beforeLog);
    });

    it("refuses mark_lost when Warehouse is disabled inside the write transaction", async () => {
      const { api, app, id, unit } = await unitBooking();
      const { owner, row: out } = await reserveClaim(api, id, unit.id, 1, true);
      const preview = await previewLoss(api, owner, out.id);
      const beforeHistory = await historyOf(app, unit.id);
      const beforeUnit = savedItem(await api.get(`${PATH}/${unit.id}`));
      {
        using _switch = disableBeforeWrite();
        const refused = await api.post(markLostPath, {
          ...owner,
          preview_token: preview.preview_token,
          reservation_id: out.id,
          revision: out.revision,
        });
        expect(refused.status).toBe(403);
        expect(refused.body).toMatchObject({
          error: t("features.api_disabled", { feature: "warehouse" }),
        });
      }
      await toggleFeature(app, await formToken(app), "warehouse", true);
      expect((await list(api, id)).reservations).toEqual([out]);
      expect(savedItem(await api.get(`${PATH}/${unit.id}`))).toEqual(
        beforeUnit,
      );
      expect(await historyOf(app, unit.id)).toEqual(beforeHistory);
    });
  },
);
