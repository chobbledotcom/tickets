import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  type Api,
  expectApiDeleteOk,
  expectApiError,
} from "#test/blackbox/api.ts";
import { addAttribute } from "#test/blackbox/attributes/support.ts";
import {
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import { openShop } from "#test/blackbox/seed.ts";
import { activityLog, formToken } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { recordQueries } from "#test-utils/record-queries.ts";

/** One ordered text child under its parent, with where its edit and delete
 *  surfaces sit. */
type ChildCase = {
  readonly label: string;
  readonly parentTable: string;
  readonly setup: (api: Api) => Promise<{
    readonly editPath: string;
    readonly itemPath: string;
    readonly table: string;
  }>;
};

const cases: readonly ChildCase[] = [
  {
    label: "Answer",
    parentTable: "questions",
    setup: async (api) => {
      const question = await createQuestionApi(api, {
        display_type: "radio",
        text: "Size?",
      });
      const withAnswer = await addAnswerApi(api, question.id, "Small");
      const answerId = withAnswer.answers.at(-1)?.id;
      if (answerId === undefined) throw new Error("Answer create missing id");
      const itemPath = `/api/admin/questions/${question.id}/answers/${answerId}`;
      return {
        editPath: `${itemPath.replace("/api", "")}/edit`,
        itemPath,
        table: "answers",
      };
    },
  },
  {
    label: "Attribute option",
    parentTable: "attributes",
    setup: async (api) => {
      const { id, optionId } = await addAttribute(api, "Size", "Small");
      const itemPath = `/api/admin/attributes/${id}/options/${optionId}`;
      return {
        editPath: `${itemPath.replace("/api", "")}/edit`,
        itemPath,
        table: "attribute_options",
      };
    },
  },
];

describeWithEnv("ordered answers and options", { db: true }, () => {
  for (const { label, parentTable, setup } of cases) {
    it(`checks only the parent before it accepts or refuses a new ${label.toLowerCase()}`, async () => {
      const { api, app } = await openShop();
      const { itemPath } = await setup(api);
      const collection = itemPath.slice(0, itemPath.lastIndexOf("/"));
      const htmlCollection = collection.replace("/api", "");
      const readsParent = new RegExp(`\\bFROM "?${parentTable}\\b`, "i");
      const childKey = collection.slice(collection.lastIndexOf("/") + 1);
      const missing = `/admin/${parentTable}/999999/${childKey}`;
      const csrfToken = await formToken(app);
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
        expect(parents).toHaveLength(status === 201 ? 2 : 1);
        expect(parents[0]).not.toMatch(/\b(answers|attribute_options|text)\b/i);
      };
      for (const text of ["", "Medium"]) {
        await checkReads(
          () =>
            app.postRaw(htmlCollection, {
              csrfToken,
              text,
            }),
          302,
        );
      }
      for (const text of ["", "Large"]) {
        await checkReads(
          () => api.post(`/api${htmlCollection}`, { text }),
          text ? 201 : 400,
        );
      }
      expect(
        (await api.get(collection.replace(/\/[^/]+$/, ""))).body,
      ).toMatchObject({
        [parentTable.replace(/s$/, "")]: {
          [childKey]: [
            { text: "Small" },
            { text: "Medium" },
            { text: "Large" },
          ],
        },
      });
    });

    for (const surface of ["HTML", "JSON"] as const) {
      it(`${surface} refuses an edit after another request deletes the ${label.toLowerCase()}`, async () => {
        const { api, app } = await openShop();
        const { editPath, itemPath, table } = await setup(api);
        const csrfToken = await formToken(app);
        const updatesChild = new RegExp(`^UPDATE "?${table}\\b`, "i");
        // Delete the row after the edit found it, before the update runs.
        using _race = aroundDbRead(
          (sql) => updatesChild.test(sql),
          async (write) => {
            await expectApiDeleteOk(api, itemPath, "Small");
            return write();
          },
        );
        if (surface === "HTML") {
          const response = await app.postRaw(editPath, {
            csrfToken,
            text: "Medium",
            timesSelected: "7",
          });
          expect(response.status).toBe(404);
        } else {
          expectApiError(
            await api.put(itemPath, { text: "Medium" }),
            404,
            `${label} not found`,
          );
        }
        const log = await activityLog(app);
        expect(log).toContain(`${label} 'Small' deleted from`);
        expect(log).not.toContain(`${label} 'Medium' updated in`);
      });
    }
  }
});
