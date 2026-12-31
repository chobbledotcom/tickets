import { assertEquals } from "@std/assert";
import { pick } from "@std/collections/pick";
import { FakeTime } from "@std/testing/time";
import * as v from "valibot";
import { stockHoldApi, stockItemApi } from "#features/stock/api-schema.ts";
import { sumOf } from "#fp";
import { addDays } from "#shared/dates/index.ts";
import { requireValue } from "#shared/required-value.ts";
import { freeStockQuantity, holdState } from "#shared/stock/holds.ts";
import { StockItemStatusSchema } from "#shared/stock/machines.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { type Answer, type Api, expectJson } from "#test/blackbox/api.ts";
import { HOLD_API, holdBody, releaseHold } from "#test/blackbox/stock/holds.ts";
import {
  addItem,
  errorOf,
  itemBody,
  itemRefusal,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { observedSteps } from "#test-utils/observed-steps.ts";

type Command =
  | readonly ["claim", string, number, string]
  | readonly ["release" | "staleRelease" | "nextDay", string];

const count = sumOf((row: { quantity: number }) => row.quantity);

const supply = async (api: Api, id: number) => {
  const path = `${PATH}/${id}`;
  const answer = await api.get(path);
  assertEquals(answer.status, 200);
  const item = savedItem(answer);
  const { holds } = expectJson(
    await api.get(`${path}/holds`),
    200,
    stockItemApi.custom.holds.responseSchema,
  );
  const status = v.parse(StockItemStatusSchema, item.status);
  if (holds.length > 0) {
    // Only Available admits checkout up to the hold guard. A stored Reserved would refuse the event itself.
    const checkout = await moveItem(api, id, "check_out", item.revision);
    assertEquals(errorOf(checkout), itemRefusal("has_hold"));
  }
  return {
    holds,
    item,
    state: {
      free: freeStockQuantity(
        { quantity: item.quantity, status },
        count(holds),
      ),
      live: holds
        .toSorted((a, b) => a.id - b.id)
        .map((hold) => ({
          heldFor: hold.held_for,
          quantity: hold.quantity,
          revision: hold.revision,
        })),
      quantity: item.quantity,
      revision: item.revision,
      status,
    },
  };
};

const claimResult = (
  answer: Answer,
  day: DateString,
  free: number,
  request: v.InferOutput<typeof stockHoldApi.createBodySchema>,
) => {
  if (answer.status === 409) {
    const conflict = expectJson(answer, 409, stockHoldApi.createConflictSchema);
    if (conflict.code === "hold_unavailable") {
      assertEquals([conflict.available, conflict.conflict_day], [free, day]);
    }
    return conflict.code;
  }
  const { hold, replayed } = v.parse(
    stockHoldApi.createResponseSchema,
    answer.body,
  );
  assertEquals(answer.status, replayed ? 200 : 201);
  const fields = ["stock_item_id", "held_for", "quantity", "last_day"] as const;
  assertEquals(pick(hold, [...fields, "first_day"]), {
    ...pick(request, fields),
    first_day: day,
  });
  return replayed ? "replayed" : "written";
};

export const observeSupply =
  (quantity: number) => async (commands: readonly Command[]) => {
    using clock = new FakeTime("2026-03-01T12:00:00Z");
    const today = () =>
      parseDateStringOrThrow(
        new Date(clock.now).toISOString().slice(0, 10),
        "Hold day",
      );
    const room = await stockRoom();
    const { api } = room;
    const { id } = await addItem(
      api,
      itemBody(room, {
        quantity,
        tracking_mode: quantity === 1 ? "unit" : "bulk",
      }),
    );
    return await observedSteps(
      () => supply(api, id),
      async ([action, name, requested, key]: Command, before) => {
        if (action === "claim") {
          const body = holdBody(
            before.item,
            name,
            addDays(today(), 1),
            requested,
            `supply-${key}`,
          );
          const answer = await api.post(HOLD_API, body);
          return claimResult(answer, today(), before.state.free, body);
        }
        const hold = requireValue(
          before.holds.find((row) => row.held_for === name),
          `Missing hold for ${name}`,
        );
        if (action === "nextDay") {
          clock.tick(DAY_MS);
          const lastDay = parseDateStringOrThrow(hold.last_day, "Last day");
          return holdState({ lastDay, outcome: hold.outcome }, today());
        }
        const answer = await releaseHold(api, {
          ...hold,
          revision: hold.revision + Number(action === "staleRelease"),
        });
        if (answer.status === 409)
          return expectJson(answer, 409, stockHoldApi.createConflictSchema)
            .code;
        assertEquals(answer, {
          body: {
            hold: { ...hold, outcome: "released", revision: hold.revision + 1 },
          },
          status: 200,
        });
        return "written";
      },
    )(commands);
  };
