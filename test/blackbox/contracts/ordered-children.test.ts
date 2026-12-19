import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectApiDeleteOk, expectApiError } from "#test/blackbox/api.ts";
import { childId, createdId, openShop } from "#test/blackbox/seed.ts";
import { activityLog, formToken } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { recordQueries } from "#test-utils/record-queries.ts";

const children = [
  {
    body: { display_type: "radio", text: "Size?" },
    child: "answers",
    label: "Answer",
    parent: "question",
    table: "answers",
  },
  {
    body: { name: "Size" },
    child: "options",
    label: "Attribute option",
    parent: "attribute",
    table: "attribute_options",
  },
] as const;

describeWithEnv("ordered answers and options", { db: true }, () => {
  for (const { body, child, label, parent, table } of children) {
    const path = `/admin/${parent}s`;
    const readsParent = new RegExp(`\\bFROM "?${parent}s\\b`, "i");
    const updatesChild = new RegExp(`^UPDATE "?${table}\\b`, "i");

    it(`checks only the parent before it accepts or refuses new ${child}`, async () => {
      const { api, app } = await openShop();
      const id = await createdId(api, `/api${path}`, parent, body);
      const collection = `${path}/${id}/${child}`;
      await childId(api, `/api${collection}`, parent, child, { text: "Small" });
      const csrfToken = await formToken(app);
      const missing = `${path}/999999/${child}`;
      expect((await app.postRaw(missing, { csrfToken, text: "" })).status).toBe(
        404,
      );
      expect((await api.post(`/api${missing}`, { text: "" })).status).toBe(404);

      const checkReads = async (
        send: () => Promise<{ status: number }>,
        status: number,
      ) => {
        const reads: string[] = [];
        using _trace = { [Symbol.dispose]: recordQueries(reads) };
        expect((await send()).status).toBe(status);
        const parents = reads.filter((sql) => readsParent.test(sql));
        // Only the API success response needs the parent with all its children.
        expect(parents).toHaveLength(status === 201 ? 2 : 1);
        expect(parents[0]).not.toMatch(/\b(answers|attribute_options|text)\b/i);
      };
      for (const text of ["", "Medium"]) {
        await checkReads(
          () => app.postRaw(collection, { csrfToken, text }),
          302,
        );
      }
      for (const text of ["", "Large"]) {
        await checkReads(
          () => api.post(`/api${collection}`, { text }),
          text ? 201 : 400,
        );
      }
      expect((await api.get(`/api${path}/${id}`)).body).toMatchObject({
        [parent]: {
          [child]: [{ text: "Small" }, { text: "Medium" }, { text: "Large" }],
        },
      });
    });

    for (const surface of ["HTML", "JSON"]) {
      it(`${surface} refuses an edit when another request deletes the ${label} first`, async () => {
        const { api, app } = await openShop();
        const id = await createdId(api, `/api${path}`, parent, body);
        const collection = `${path}/${id}/${child}`;
        const row = await childId(api, `/api${collection}`, parent, child, {
          text: "Small",
        });
        const item = `${collection}/${row}`;
        const csrfToken = await formToken(app);
        // Let the delete commit after the edit found its row, before the update.
        using _race = aroundDbRead(
          (sql) => updatesChild.test(sql),
          async (write) => {
            await expectApiDeleteOk(api, `/api${item}`, "Small");
            return write();
          },
        );
        const text = "Medium";
        if (surface === "HTML") {
          const response = await app.postRaw(`${item}/edit`, {
            csrfToken,
            text,
            timesSelected: "7",
          });
          expect(response.status).toBe(404);
        } else {
          expectApiError(
            await api.put(`/api${item}`, { text }),
            404,
            `${label} not found`,
          );
        }
        expect((await api.get(`/api${path}/${id}`)).body).toMatchObject({
          [parent]: { [child]: [] },
        });
        const log = await activityLog(app);
        expect(log).toContain(`${label} 'Small' deleted from`);
        expect(log).not.toContain(`${label} 'Medium' updated in`);
      });
    }
  }
});
