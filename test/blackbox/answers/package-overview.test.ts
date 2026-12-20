import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  hidden,
  setQuantity,
  tabText,
  withBooking,
} from "#test/blackbox/answers/hidden.ts";
import {
  addPartyPack,
  fieldFor,
  openDiscos,
  withPupilName,
} from "#test/blackbox/bookings/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

describeWithEnv("package answers on Overview", { db: true }, () => {
  it("names both tickets without an extra read when one answer moves to the warning", async () => {
    const discos = await openDiscos();
    const pack = await addPartyPack(discos, [discos.discoA], { quantity: 2 });
    const shop = await withPupilName(discos, undefined, "quantity");
    const pupil = (ticket: number) =>
      fieldFor(shop.question, shop.discoA, { packageId: pack.id, ticket });
    const order = await createApp(inProcess).submit(`/ticket/${pack.slug}`, {
      email: "pta@example.com",
      name: "PTA Parent",
      [`packageQuantity${pack.id}`]: "1",
      [pupil(1)]: "Ava",
      [pupil(2)]: "Amy",
    });
    expect(order.status).toBe(303);
    const booked = await withBooking(shop);
    const read = () => tabText(booked);
    const before = await measureWarmRequest(read, read);
    expect(before.result).not.toContain(hidden(1));
    expect(before.calls).toBeLessThanOrEqual(3);

    expect((await setQuantity(booked, 1)).status).toBe(303);
    const after = await measureWarmRequest(read, read);
    expectIncludesAll(after.result, [
      "Pupil name (Disco A in Party Pack, item 1) Ava",
      `${hidden(1)} Pupil name (Disco A in Party Pack, item 2) Amy`,
    ]);
    expect(after.calls).toBeLessThanOrEqual(before.calls);
  });
});
