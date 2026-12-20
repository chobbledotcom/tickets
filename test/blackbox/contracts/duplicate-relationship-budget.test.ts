import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { sql, sqlLiteral } from "#db/sql.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { type Api, createApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { addGroup, addListing } from "#test/blackbox/seed.ts";
import { times } from "#test-utils/arrays.ts";
import {
  expectFlash,
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll, expectSeeOther } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { baseListingForm } from "#test-utils/factories.ts";
import { listingEditPageHtml } from "#test-utils/parents.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import {
  measureWarmRequest,
  wrapDbClient,
} from "#test-utils/record-queries.ts";
import {
  adminFormPost,
  adminGet,
  adminMultipartPost,
  createTestApiKeyToken,
} from "#test-utils/session.ts";
import { extractFormEntries } from "#test-utils/test-browser/forms.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

const Listings = v.object({
  listings: v.array(v.object({ id: v.number(), name: v.string() })),
});

const listingIds = async (api: Api) => {
  const answer = await api.get("/api/admin/listings");
  expect(answer.status).toBe(200);
  const { listings } = v.parse(Listings, answer.body);
  return new Map(listings.map(({ name, id }) => [name, id]));
};

const expectChildren = async (id: number, children: number[]) => {
  const entries = extractFormEntries(await listingEditPageHtml(id));
  const selected = new URLSearchParams(entries).getAll("childListingIds");
  expect(selected.toSorted()).toEqual(children.map(String).toSorted());
};

const setChildren = async (api: Api, parent: number, children: number[]) => {
  const answer = await api.put(`/api/admin/listings/${parent}`, {
    child_listing_ids: children,
  });
  expect(answer.status).toBe(200);
};

/** Exclude the form GET. Count all database calls for the POST. */
const measurePost = async (
  form: string,
  post: () => Promise<{ response: Response }>,
) => {
  const { calls, result } = await measureWarmRequest(async () => {
    const page = await adminGet(form);
    expect(page.status).toBe(200);
    await page.body?.cancel();
  }, post);
  expect(calls).toBeGreaterThan(0);
  expect(calls).toBeLessThan(50);
  return { calls, response: result.response };
};

const listing = (api: Api, name: string, groupIds: number[] = []) =>
  addListing(api, { group_ids: groupIds, max_attendees: 20, name });

const copyFestival = (form: string, newName: string) =>
  adminFormPost(form, {
    nameFind: "Festival",
    nameReplace: newName,
    newName,
  });

/** A second operator saves the new group after its batch commits, before
 * the first operator attaches its children. Both operators use real routes. */
const copyDuringPackageSave = async (
  api: Api,
  group: number,
  hidden: boolean,
) => {
  const db = rawDbClient();
  const restore = wrapDbClient({
    batch: () => {},
    execute: () => null,
    takeBatch: (statements, mode) => {
      const inserted = statements.findIndex(({ sql }) =>
        /^\s*INSERT INTO "?groups"?\s*\(/i.test(sql),
      );
      if (inserted < 0) return null;
      const savePackage = async () => {
        const results = await db.batch(statements, mode);
        const id = v.parse(v.number(), results[inserted]!.rows[0]!.id);
        const saved = await api.put(`/api/admin/groups/${id}`, {
          hide_package_listings: hidden,
          is_package: true,
        });
        expect(saved).toMatchObject({
          body: { group: { hide_package_listings: hidden, is_package: true } },
          status: 200,
        });
        return results;
      };
      return savePackage();
    },
  });
  try {
    return await copyFestival(`/admin/groups/${group}/duplicate`, "Spring");
  } finally {
    restore();
  }
};

describeWithEnv("Duplicate with required child listings", { db: true }, () => {
  it("copies twelve children with no more database calls than one child", async () => {
    const api = createApi(inProcess, await createTestApiKeyToken());
    const parent = await listing(api, "Show");
    const children = await Array.fromAsync({ length: 12 }, (_, index) =>
      listing(api, `Seat ${index}`),
    );
    const copy = async (count: number) => {
      const expected = children.slice(0, count).map(({ id }) => id);
      await setChildren(api, parent.id, expected);
      const name = `Show copy ${count}`;
      const { calls, response } = await measurePost(
        `/admin/listing/${parent.id}/duplicate`,
        () =>
          adminMultipartPost("/admin/listing", {
            ...baseListingForm,
            duplicatedFrom: String(parent.id),
            name,
          }),
      );
      expectRedirectWithFlash("/admin", "Listing created")(response);
      const ids = await listingIds(api);
      await expectChildren(requiredMapValue(ids, name), expected);
      return calls;
    };
    const one = await copy(1);
    expect(await copy(12)).toBeLessThanOrEqual(one);
  });

  it("copies five parents with no more database calls than one linked parent in the same group", async () => {
    const api = createApi(inProcess, await createTestApiKeyToken());
    const group = await addGroup(api, "Festival");
    const shared = await listing(api, "Festival pass", [group]);
    const parentNames = times(5)((index) => `Stage ${index}`);
    const stages = await Array.fromAsync(parentNames, async (name) => ({
      extra: await listing(api, `${name} outside option`),
      parent: await listing(api, `Festival ${name}`, [group]),
    }));
    const linkStage = ({ parent, extra }: (typeof stages)[number]) =>
      setChildren(api, parent.id, [shared.id, extra.id]);
    const copy = async (name: string, linked: number) => {
      const form = `/admin/groups/${group}/duplicate`;
      const { calls, response } = await measurePost(form, () =>
        copyFestival(form, name),
      );
      expectSeeOther(response, /^\/admin\/groups\/\d+\?/);
      expectFlash(response, `Duplicated 'Festival' to '${name}' (x6 listings)`);
      const ids = await listingIds(api);
      const pass = requiredMapValue(ids, `${name} pass`);
      for (const [index, stage] of stages.entries()) {
        await expectChildren(
          requiredMapValue(ids, `${name} ${parentNames[index]}`),
          index < linked ? [pass, stage.extra.id] : [],
        );
      }
      return calls;
    };
    await linkStage(stages[0]!);
    const one = await copy("Spring", 1);
    for (const stage of stages.slice(1)) await linkStage(stage);
    expect(await copy("Summer", stages.length)).toBeLessThanOrEqual(one);
  });

  it("refuses a gate when an earlier copy keeps its link to that listing", async () => {
    const api = createApi(inProcess, await createTestApiKeyToken());
    const group = await addGroup(api, "Festival");
    const first = await listing(api, "Festival show", [group]);
    const second = await listing(api, "Festival trip", [group]);
    const pass = await addListing(api, {
      group_ids: [group],
      max_attendees: 13,
      name: "Festival pass",
    });
    const seat = await listing(api, "Seat");
    await setChildren(api, first.id, [seat.id]);
    await setChildren(api, second.id, [seat.id]);
    // The operator attaches the source pass and the later copy to the first copy.
    const { response } = await withDbFault(
      sql`CREATE TRIGGER keep_copy_child AFTER INSERT ON group_listings
          WHEN NEW.listing_id = (SELECT MAX(id) FROM listings)
          BEGIN
            INSERT INTO listing_parents (parent_listing_id, child_listing_id)
            SELECT copies.earlier, child.id
            FROM (SELECT MIN(copy.id) AS earlier, MAX(copy.id) AS later FROM listings AS copy
                  WHERE copy.id > ${sqlLiteral(seat.id)} AND copy.max_attendees = 20) AS copies
            JOIN listings AS child ON child.id IN (copies.later, ${sqlLiteral(pass.id)});
          END`,
      "keep_copy_child",
      () => copyFestival(`/admin/groups/${group}/duplicate`, "Spring"),
    );
    const ids = await listingIds(api);
    const names = ["Spring show", "Spring trip"].toSorted(
      (a, b) => requiredMapValue(ids, a) - requiredMapValue(ids, b),
    );
    const [earlier, later] = names;
    await expectFormError(
      response,
      t("listings_table.children_err_parent_is_child", { name: later! }),
      409,
    );
    await expectChildren(requiredMapValue(ids, earlier!), [
      seat.id,
      pass.id,
      requiredMapValue(ids, later!),
      requiredMapValue(ids, "Spring pass"),
    ]);
    await expectChildren(requiredMapValue(ids, later!), []);
    await expectChildren(second.id, [seat.id]);
  });

  for (const hidden of [false, true]) {
    const visibility = hidden ? "hidden" : "visible";
    it(`respects a ${visibility} package saved before the copy attaches its children`, async () => {
      const api = createApi(inProcess, await createTestApiKeyToken());
      const group = await addGroup(api, "Festival");
      const parent = await listing(api, "Festival parent", [group]);
      const child = await listing(api, "Festival child", [group]);
      const outsideParent = await listing(api, "Outside parent");
      const outsideChild = await listing(api, "Outside child");
      await setChildren(api, parent.id, [outsideChild.id]);
      await setChildren(api, outsideParent.id, [child.id]);

      const { response } = await copyDuringPackageSave(api, group, hidden);
      const html = await expectFormError(
        response,
        "Duplicated 'Festival' to 'Spring' (x2 listings)",
        409,
      );
      expectIncludesAll(pageText(html), [
        t("error.package_child_is_member"),
        ...(hidden ? [t("error.package_gate_in_hidden")] : []),
      ]);
      const ids = await listingIds(api);
      await expectChildren(
        requiredMapValue(ids, "Spring parent"),
        hidden ? [] : [outsideChild.id],
      );
      await expectChildren(parent.id, [outsideChild.id]);
      await expectChildren(outsideParent.id, [child.id]);
    });
  }
});
