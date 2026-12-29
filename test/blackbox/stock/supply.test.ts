import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stockHoldApi } from "#features/stock/api-schema.ts";
import { requireValue } from "#shared/required-value.ts";
import { expectJson } from "#test/blackbox/api.ts";
import { HOLD_API, holdBody } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  historyOf,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("competing stock holds", { db: true }, () => {
  it("sets the whole batch aside once and leaves all units on hand", async () => {
    const room = await stockRoom();
    const item = await addBulkItem(room);
    const path = `${PATH}/${item.id}`;
    const names = ["Ada", "Ben"];
    const answers = await Promise.all(
      names.map((name) => room.api.post(HOLD_API, holdBody(item, name))),
    );
    expect(answers.map(({ status }) => status).toSorted()).toEqual([201, 409]);
    const winner = answers.findIndex(({ status }) => status === 201);
    expect(answers[1 - winner]).toMatchObject({
      body: { code: "hold_unavailable" },
      status: 409,
    });
    const { hold, replayed } = expectJson(
      requireValue(answers[winner], "No successful hold"),
      201,
      stockHoldApi.createResponseSchema,
    );
    expect(replayed).toBe(false);
    expect(hold).toMatchObject({
      held_for: names[winner],
      outcome: "open",
      quantity: item.quantity,
      stock_item_id: item.id,
    });
    expect((await room.api.get(`${path}/holds`)).body).toEqual({
      holds: [hold],
    });
    expect(savedItem(await room.api.get(path))).toEqual({
      ...item,
      status: "reserved",
    });
    expect(await historyOf(room.app, item.id)).toEqual([["Added", "—", "B1"]]);
  });
});
