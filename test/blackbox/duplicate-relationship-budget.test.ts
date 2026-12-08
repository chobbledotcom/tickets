import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { requiredMapValue } from "#fp";
import { type Api, createApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { addGroup, addListing } from "#test/blackbox/seed.ts";
import { times } from "#test-utils/arrays.ts";
import {
  expectFlash,
  expectRedirect,
  expectRedirectWithFlash,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { baseListingForm } from "#test-utils/factories.ts";
import { listingEditPageHtml } from "#test-utils/parents.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import {
  adminFormPost,
  adminGet,
  adminMultipartPost,
  createTestApiKeyToken,
} from "#test-utils/session.ts";
import { extractFormEntries } from "#test-utils/test-browser/forms.ts";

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

/** Exclude the form GET. Count the POST from authentication to the redirect. */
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
        adminFormPost(form, {
          nameFind: "Festival",
          nameReplace: name,
          newName: name,
        }),
      );
      expectRedirect(response, /^\/admin\/groups\/\d+\?/);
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
});
