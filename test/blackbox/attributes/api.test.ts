/**
 * Admin attributes and options JSON API: CRUD, exact snake-cased option wire
 * shapes, rename-while-in-use, cross-attribute option 404s, validation
 * refusals, cookie+CSRF auth, and HTML-to-API parity. Role refusals,
 * missing-attribute 404s, malformed JSON bodies, feature-off gates, and wrong
 * delete confirmations are covered across all routes by `admin-api/roles.test.ts`,
 * `admin-api/guards.test.ts`, and `contracts/delete-confirmation.test.ts`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectApiDeleteOk, expectJson } from "#test/blackbox/api.ts";
import {
  ADMIN_ATTRIBUTES,
  ATTRIBUTES,
  AttributeEnvelope,
  AttributeListEnvelope,
  selectionOf,
} from "#test/blackbox/attributes/support.ts";
import {
  expectChildNotFound,
  expectRefusedApiWrites,
} from "#test/blackbox/record-pages.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import {
  activityLog,
  followed,
  openSessionApi,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > attributes api", { db: true }, () => {
  it("supports attribute and option JSON CRUD, snake-cased wire shapes, validation, and cookie+CSRF auth", async () => {
    const { api, app } = await openShop();

    // Empty collection returns { attributes: [] }.
    const empty = await api.get(ATTRIBUTES);
    expect([empty.status, empty.body]).toEqual([200, { attributes: [] }]);

    // Create attributes sequentially -> default scope "listing", empty options, increasing sort_order.
    const first = expectJson(
      await api.post(ATTRIBUTES, { name: "Difficulty" }),
      201,
      AttributeEnvelope,
    ).attribute;
    expect(first).toMatchObject({
      name: "Difficulty",
      options: [],
      scope: "listing",
    });

    const second = expectJson(
      await api.post(ATTRIBUTES, { name: "Format" }),
      201,
      AttributeEnvelope,
    ).attribute;
    expect(second.sort_order).toBeGreaterThan(first.sort_order);

    // Create refusals leave collection unchanged.
    await expectRefusedApiWrites(
      api,
      "POST",
      ATTRIBUTES,
      [
        [{}, "name is required"],
        [{ name: "   " }, "name is required"],
        [{ name: 42 }, "name must be a string"],
        [
          { name: "x".repeat(251) },
          "Attribute name must be 250 characters or fewer",
        ],
      ],
      ATTRIBUTES,
    );

    // Option create appends in order with exact snake-cased option shape; blank/missing refused.
    const afterOpt1 = expectJson(
      await api.post(`${ATTRIBUTES}/${first.id}/options`, { text: "Easy" }),
      201,
      AttributeEnvelope,
    ).attribute;
    expect(afterOpt1.options).toEqual([
      {
        attribute_id: first.id,
        id: afterOpt1.options[0]!.id,
        sort_order: 0,
        text: "Easy",
      },
    ]);

    const afterOpt2 = expectJson(
      await api.post(`${ATTRIBUTES}/${first.id}/options`, { text: "Hard" }),
      201,
      AttributeEnvelope,
    ).attribute;
    expect(afterOpt2.options.map((o) => [o.text, o.sort_order])).toEqual([
      ["Easy", 0],
      ["Hard", 1],
    ]);
    const [easy, hard] = [afterOpt2.options[0]!, afterOpt2.options[1]!];

    const longOption = "x".repeat(250);
    const otherOpt = expectJson(
      await api.post(`${ATTRIBUTES}/${second.id}/options`, {
        text: ` ${longOption} `,
      }),
      201,
      AttributeEnvelope,
    ).attribute.options[0]!;

    const invalidOptions = [
      [{}, "text is required"],
      [{ text: "   " }, "text is required"],
      [
        { text: `${longOption}x` },
        "Option text must be 250 characters or fewer",
      ],
    ] as const;
    await expectRefusedApiWrites(
      api,
      "POST",
      `${ATTRIBUTES}/${first.id}/options`,
      invalidOptions,
      `${ATTRIBUTES}/${first.id}`,
    );

    // List and single GET return full snake-cased rows in display order.
    expect(
      expectJson(
        await api.get(ATTRIBUTES),
        200,
        AttributeListEnvelope,
      ).attributes.map((a) => [a.name, a.options.map((o) => o.text)]),
    ).toEqual([
      ["Difficulty", ["Easy", "Hard"]],
      ["Format", [longOption]],
    ]);
    expect(
      expectJson(
        await api.get(`${ATTRIBUTES}/${first.id}`),
        200,
        AttributeEnvelope,
      ).attribute,
    ).toEqual(afterOpt2);

    // Rename attribute while a listing selects its options (omitting scope) succeeds and preserves links/options.
    const listing = await addListing(api, {
      attribute_option_ids: [easy.id, hard.id],
      max_attendees: 5,
      name: "Climb",
    });
    expect(
      expectJson(
        await api.put(`${ATTRIBUTES}/${first.id}`, { name: "Skill Level" }),
        200,
        AttributeEnvelope,
      ).attribute,
    ).toEqual({
      ...afterOpt2,
      name: "Skill Level",
    });
    expect(await selectionOf(api, listing)).toEqual([easy.id, hard.id]);

    // Attribute update refusals leave attribute unchanged.
    await expectRefusedApiWrites(
      api,
      "PUT",
      `${ATTRIBUTES}/${first.id}`,
      [
        [{ name: 42 }, "name must be a string"],
        [{ name: {} }, "name must be a string"],
        [{ name: null }, "name must be a string"],
        [{ name: "" }, "name cannot be empty"],
        [{ name: "   " }, "name cannot be empty"],
        [
          { name: "x".repeat(251) },
          "Attribute name must be 250 characters or fewer",
        ],
      ],
      `${ATTRIBUTES}/${first.id}`,
    );

    // Option PUT renames and returns full snake-cased attribute; blank/missing refused.
    expect(
      expectJson(
        await api.put(`${ATTRIBUTES}/${first.id}/options/${easy.id}`, {
          text: "Beginner",
        }),
        200,
        AttributeEnvelope,
      ).attribute.options,
    ).toEqual([
      { attribute_id: first.id, id: easy.id, sort_order: 0, text: "Beginner" },
      { attribute_id: first.id, id: hard.id, sort_order: 1, text: "Hard" },
    ]);
    await expectRefusedApiWrites(
      api,
      "PUT",
      `${ATTRIBUTES}/${first.id}/options/${easy.id}`,
      invalidOptions,
      `${ATTRIBUTES}/${first.id}`,
    );

    // Missing or cross-attribute option ID under an existing attribute returns 404 "Attribute option not found".
    await expectChildNotFound(api, {
      childSegment: "options",
      error: "Attribute option not found",
      foreignChildId: otherOpt.id,
      otherParentPath: `${ATTRIBUTES}/${second.id}`,
      parentPath: `${ATTRIBUTES}/${first.id}`,
      putBody: { text: "Nope" },
    });

    // Deleting one option removes only that option and its listing link, keeping sibling options.
    await expectApiDeleteOk(
      api,
      `${ATTRIBUTES}/${first.id}/options/${easy.id}`,
      "Beginner",
    );
    expect(await selectionOf(api, listing)).toEqual([hard.id]);
    expect(
      expectJson(
        await api.get(`${ATTRIBUTES}/${first.id}`),
        200,
        AttributeEnvelope,
      ).attribute.options.map((o) => o.text),
    ).toEqual(["Hard"]);

    // Deleting an attribute cascades its options and listing links.
    await expectApiDeleteOk(api, `${ATTRIBUTES}/${first.id}`, "Skill Level");
    expect((await api.get(`${ATTRIBUTES}/${first.id}`)).status).toBe(404);
    expect(await selectionOf(api, listing)).toEqual([]);

    // Owner cookie+CSRF auth works on GET, POST attribute, and POST option; HTML create is visible via API.
    const sessionApi = await openSessionApi(app);
    expect((await sessionApi.get(ATTRIBUTES)).status).toBe(200);
    const cookieAttrId = expectJson(
      await sessionApi.post(ATTRIBUTES, { name: "Cookie Attr" }),
      201,
      AttributeEnvelope,
    ).attribute.id;
    expect(
      (
        await sessionApi.post(`${ATTRIBUTES}/${cookieAttrId}/options`, {
          text: "Cookie Opt",
        })
      ).status,
    ).toBe(201);
    expect(
      expectJson(
        await api.get(`${ATTRIBUTES}/${cookieAttrId}`),
        200,
        AttributeEnvelope,
      ).attribute.options.map((o) => o.text),
    ).toEqual(["Cookie Opt"]);

    const htmlCreated = await followed(
      app,
      await app.submit(
        `${ADMIN_ATTRIBUTES}/new`,
        { name: "HTML Parity" },
        ADMIN_ATTRIBUTES,
      ),
    );
    expect(htmlCreated.html).toContain("Attribute created");
    expect(
      expectJson(
        await api.get(ATTRIBUTES),
        200,
        AttributeListEnvelope,
      ).attributes.map((a) => a.name),
    ).toContain("HTML Parity");

    expectIncludesAll(await activityLog(app), [
      "Attribute 'Difficulty' created",
      "Attribute 'Skill Level' updated",
      "Attribute option 'Easy' added to Difficulty",
      "Attribute option 'Beginner' updated in Skill Level",
      "Attribute option 'Beginner' deleted from Skill Level",
      "Attribute 'Skill Level' deleted",
    ]);
  });
});
