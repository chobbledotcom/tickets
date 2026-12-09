import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { encrypt } from "#crypto/encryption.ts";
import { execute, queryAll, queryOne, withTransaction } from "#db/client.ts";
import { defineOrderedCollection } from "#db/ordered-collection.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import { registerTableInvalidation } from "#shared/cache-registry.ts";
import {
  childOf,
  shopWithCategory,
  topLevel,
} from "#test/blackbox/categories-support.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const statuses = defineOrderedCollection({
  key: "id",
  table: "attendee_statuses",
});
const answers = defineOrderedCollection({
  key: "id",
  scope: "question_id",
  table: "answers",
});
const oneBasedAnswers = defineOrderedCollection({
  key: "id",
  scope: "question_id",
  start: 1,
  table: "answers",
});
const pageItems = defineOrderedCollection({
  key: ["item_type", "item_id"] as const,
  scope: "page_id",
  table: "site_page_items",
});

const insertStatus = async (sortOrder: number): Promise<number> => {
  const statement = insertInto(tables.attendee_statuses, {
    name: await encrypt("status"),
    reservationAmount: "0",
    sortOrder: sortOrder,
  });
  return Number((await execute(statement)).lastInsertRowid);
};

const statusOrder = async (id: number): Promise<number> =>
  (await queryOne<{ sort_order: number }>(
    sql`SELECT sort_order FROM attendee_statuses WHERE id = ${id}`,
  ))!.sort_order;

const insertAnswer = async (
  questionId: number,
  sortOrder: number,
): Promise<number> => {
  const result = await execute(
    sql`INSERT INTO answers (question_id, text, sort_order, active) VALUES (${questionId}, '', ${sortOrder}, 1)`,
  );
  return Number(result.lastInsertRowid);
};

const insertPageItem = (
  pageId: number,
  itemType: string,
  itemId: number,
  sortOrder: number,
): Promise<unknown> =>
  execute(
    sql`INSERT INTO site_page_items (page_id, item_type, item_id, sort_order) VALUES (${pageId}, ${itemType}, ${itemId}, ${sortOrder})`,
  );

describeWithEnv("db > ordered collection", { db: true }, () => {
  it("appends and arranges a flat scalar-key collection", async () => {
    const first = await insertStatus(4);
    const second = await insertStatus(0);

    await statuses.append({ key: second });
    expect(await statusOrder(second)).toBe(5);
    expect(await statuses.next({})).toBe(6);

    await statuses.arrange({ keys: [second, first] });
    expect(await statusOrder(second)).toBe(0);
    expect(await statusOrder(first)).toBe(1);
  });

  it("arranges from the collection's starting order", async () => {
    const first = await insertAnswer(50, 7);
    const second = await insertAnswer(50, 3);
    const third = await insertAnswer(50, 9);

    await oneBasedAnswers.arrange({ keys: [third, first, second], scope: 50 });

    expect(
      await queryAll<{ id: number; sort_order: number }>(
        sql`SELECT id, sort_order FROM answers WHERE question_id = ${50} ORDER BY sort_order`,
      ),
    ).toEqual([
      { id: third, sort_order: 1 },
      { id: first, sort_order: 2 },
      { id: second, sort_order: 3 },
    ]);
  });

  it("computes and appends order inside one scope", async () => {
    await insertAnswer(10, 2);
    const appended = await insertAnswer(10, 0);
    await insertAnswer(20, 99);

    expect(
      await answers.nextMany({ items: [{ scope: 10 }, { scope: 20 }] }),
    ).toEqual([3, 100]);
    await answers.append({ key: appended, scope: 10 });

    const rows = await queryAll<{ sort_order: number }>(
      sql`SELECT sort_order FROM answers WHERE question_id = ${10} ORDER BY sort_order`,
    );
    expect(rows.map((row) => row.sort_order)).toEqual([2, 3]);
  });

  it("allocates and arranges root rows without changing a child", async () => {
    const categories = defineOrderedCollection({
      key: "id",
      scope: "parent_category_id",
      start: 1,
      table: "categories",
    });
    const { app, category: first } = await shopWithCategory("Shows");
    const second = await topLevel(app, "Classes");
    const child = await childOf(app, first.id, "Evening");

    expect(
      await categories.nextMany({
        items: [{ scope: null }, { scope: first.id }],
      }),
    ).toEqual([3, 2]);
    await categories.arrange({
      keys: [second.id, child.id, first.id],
      scope: null,
    });
    expect(
      await queryAll(sql`SELECT id, sort_order FROM categories ORDER BY id`),
    ).toEqual([
      { id: first.id, sort_order: 3 },
      { id: second.id, sort_order: 1 },
      { id: child.id, sort_order: 1 },
    ]);
  });

  for (const [title, collection, start] of [
    ["starts an empty default collection at zero", answers, 0],
    [
      "uses the collection's starting order when its scope is empty",
      oneBasedAnswers,
      1,
    ],
  ] as const) {
    it(title, async () => {
      const appended = await insertAnswer(30, 0);

      expect(await collection.next({ scope: 40 })).toBe(start);
      await collection.append({ key: appended, scope: 30 });
      expect(
        await queryOne<{ sort_order: number }>(
          sql`SELECT sort_order FROM answers WHERE id = ${appended}`,
        ),
      ).toEqual({ sort_order: start });
    });
  }

  it("arranges composite keys without changing the same id in another scope", async () => {
    await insertPageItem(1, "listing", 7, 10);
    await insertPageItem(1, "group", 7, 20);
    await insertPageItem(2, "listing", 7, 30);

    await pageItems.arrange({
      keys: [
        ["group", 7],
        ["listing", 7],
      ],
      scope: 1,
    });

    const rows = await queryAll<{
      item_type: string;
      page_id: number;
      sort_order: number;
    }>(
      sql`SELECT page_id, item_type, sort_order FROM site_page_items ORDER BY page_id, item_type`,
    );
    expect(rows).toEqual([
      { item_type: "group", page_id: 1, sort_order: 0 },
      { item_type: "listing", page_id: 1, sort_order: 1 },
      { item_type: "listing", page_id: 2, sort_order: 30 },
    ]);
  });

  it("appends a composite key after every different sibling", async () => {
    await insertPageItem(3, "listing", 8, 4);
    await insertPageItem(3, "group", 7, 5);
    await insertPageItem(3, "listing", 7, 0);
    await insertPageItem(4, "group", 99, 100);

    await pageItems.append({ key: ["listing", 7], scope: 3 });

    expect(
      await queryOne<{ sort_order: number }>(
        sql`SELECT sort_order FROM site_page_items WHERE page_id = ${3} AND item_type = ${"listing"} AND item_id = ${7}`,
      ),
    ).toEqual({ sort_order: 6 });
  });

  it("invalidates table caches after an arrange", async () => {
    const first = await insertStatus(4);
    const second = await insertStatus(5);
    let invalidations = 0;
    const unregister = registerTableInvalidation(["attendee_statuses"], () => {
      invalidations += 1;
    });

    try {
      await statuses.arrange({ keys: [second, first] });
      expect(invalidations).toBe(1);
    } finally {
      unregister();
    }
  });

  it("leaves a key in another scope alone", async () => {
    const first = await insertAnswer(1, 10);
    const otherScope = await insertAnswer(2, 20);

    await answers.arrange({ keys: [otherScope, first], scope: 1 });

    expect(
      await queryAll<{ id: number; sort_order: number }>(
        sql`SELECT id, sort_order FROM answers ORDER BY id`,
      ),
    ).toEqual([
      { id: first, sort_order: 1 },
      { id: otherScope, sort_order: 20 },
    ]);
  });

  it("uses a caller-owned transaction for next order and append", async () => {
    const first = await insertStatus(8);
    const second = await withTransaction(async (transaction) => {
      const result = await transaction.execute(
        sql`INSERT INTO attendee_statuses (name, reservation_amount, sort_order) VALUES (${"transaction"}, ${"0"}, ${0})`,
      );
      const id = Number(result.lastInsertRowid);
      expect(await statuses.next({ transaction })).toBe(9);
      await statuses.append({ key: id, transaction });
      await statuses.arrange({ keys: [id, first], transaction });
      return id;
    });

    expect(await statusOrder(second)).toBe(0);
    expect(await statusOrder(first)).toBe(1);
  });

  it("reads the next order inside a scope of two columns", async () => {
    const itemsOfOneType = defineOrderedCollection({
      key: "item_id",
      scope: ["page_id", "item_type"] as const,
      table: "site_page_items",
    });
    const otherType = insertPageItem(3, "page", 2, 9);
    const otherPage = insertPageItem(5, "listing", 3, 7);
    await Promise.all([
      insertPageItem(3, "listing", 1, 4),
      otherType,
      otherPage,
    ]);

    expect(await itemsOfOneType.next({ scope: [3, "listing"] })).toBe(5);
  });
});
