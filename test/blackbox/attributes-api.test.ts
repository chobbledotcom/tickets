/**
 * Admin attributes and options JSON API: CRUD, exact snake-cased option wire
 * shapes, rename-while-in-use, cross-attribute option 404s, validation
 * refusals, cookie+CSRF auth, and HTML-to-API parity. Role refusals,
 * missing-attribute 404s, malformed JSON bodies, feature-off gates, and wrong
 * delete confirmations are covered across all routes by `admin-api-roles.test.ts`,
 * `admin-api-guards.test.ts`, and `delete-confirmation.test.ts`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { createSessionApi } from "#test/blackbox/api.ts";
import {
  ADMIN_ATTRIBUTES,
  ATTRIBUTES,
  AttributeEnvelope,
  AttributeListEnvelope,
  openShop,
  selectionOf,
} from "#test/blackbox/attributes.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { expectRefusedApiWrites } from "#test/blackbox/record-pages.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { activityLog, followed, formToken } from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > attributes api", { db: true }, () => {
  it("supports attribute and option JSON CRUD, snake-cased wire shapes, validation, and cookie+CSRF auth", async () => {
    const { api, app } = await openShop();

    // Empty collection returns { attributes: [] }.
    const empty = await api.get(ATTRIBUTES);
    expect([empty.status, empty.body]).toEqual([200, { attributes: [] }]);

    // Create attributes sequentially -> default scope "listing", empty options, increasing sort_order.
    const firstRes = await api.post(ATTRIBUTES, { name: "Difficulty" });
    expect(firstRes.status).toBe(201);
    const first = v.parse(AttributeEnvelope, firstRes.body).attribute;
    expect(first).toMatchObject({
      name: "Difficulty",
      options: [],
      scope: "listing",
    });

    const secondRes = await api.post(ATTRIBUTES, { name: "Format" });
    expect(secondRes.status).toBe(201);
    const second = v.parse(AttributeEnvelope, secondRes.body).attribute;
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
    const opt1Res = await api.post(`${ATTRIBUTES}/${first.id}/options`, {
      text: "Easy",
    });
    expect(opt1Res.status).toBe(201);
    const afterOpt1 = v.parse(AttributeEnvelope, opt1Res.body).attribute;
    expect(afterOpt1.options).toEqual([
      {
        attribute_id: first.id,
        id: afterOpt1.options[0]!.id,
        sort_order: 0,
        text: "Easy",
      },
    ]);

    const opt2Res = await api.post(`${ATTRIBUTES}/${first.id}/options`, {
      text: "Hard",
    });
    expect(opt2Res.status).toBe(201);
    const afterOpt2 = v.parse(AttributeEnvelope, opt2Res.body).attribute;
    expect(afterOpt2.options.map((o) => [o.text, o.sort_order])).toEqual([
      ["Easy", 0],
      ["Hard", 1],
    ]);
    const [easy, hard] = [afterOpt2.options[0]!, afterOpt2.options[1]!];

    const otherOptRes = await api.post(`${ATTRIBUTES}/${second.id}/options`, {
      text: "Online",
    });
    expect(otherOptRes.status).toBe(201);
    const otherOpt = v.parse(AttributeEnvelope, otherOptRes.body).attribute
      .options[0]!;

    await expectRefusedApiWrites(
      api,
      "POST",
      `${ATTRIBUTES}/${first.id}/options`,
      [
        [{}, "text is required"],
        [{ text: "   " }, "text is required"],
      ],
      `${ATTRIBUTES}/${first.id}`,
    );

    // List and single GET return full snake-cased rows in display order.
    const listed = await api.get(ATTRIBUTES);
    expect(listed.status).toBe(200);
    expect(
      v
        .parse(AttributeListEnvelope, listed.body)
        .attributes.map((a) => [a.name, a.options.map((o) => o.text)]),
    ).toEqual([
      ["Difficulty", ["Easy", "Hard"]],
      ["Format", ["Online"]],
    ]);
    const single = await api.get(`${ATTRIBUTES}/${first.id}`);
    expect(single.status).toBe(200);
    expect(v.parse(AttributeEnvelope, single.body).attribute).toEqual(
      afterOpt2,
    );

    // Rename attribute while a listing selects its options (omitting scope) succeeds and preserves links/options.
    const listing = await addListing(api, {
      attribute_option_ids: [easy.id, hard.id],
      max_attendees: 5,
      name: "Climb",
    });
    const renamedRes = await api.put(`${ATTRIBUTES}/${first.id}`, {
      name: "Skill Level",
    });
    expect(renamedRes.status).toBe(200);
    expect(v.parse(AttributeEnvelope, renamedRes.body).attribute).toEqual({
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
    const optRenamed = await api.put(
      `${ATTRIBUTES}/${first.id}/options/${easy.id}`,
      { text: "Beginner" },
    );
    expect(optRenamed.status).toBe(200);
    expect(
      v.parse(AttributeEnvelope, optRenamed.body).attribute.options,
    ).toEqual([
      { attribute_id: first.id, id: easy.id, sort_order: 0, text: "Beginner" },
      { attribute_id: first.id, id: hard.id, sort_order: 1, text: "Hard" },
    ]);
    await expectRefusedApiWrites(
      api,
      "PUT",
      `${ATTRIBUTES}/${first.id}/options/${easy.id}`,
      [
        [{}, "text is required"],
        [{ text: "   " }, "text is required"],
      ],
      `${ATTRIBUTES}/${first.id}`,
    );

    // Missing or cross-attribute option ID under an existing attribute returns 404 "Attribute option not found".
    for (const wrongOptId of [otherOpt.id, 999_999]) {
      expect(
        await api.put(`${ATTRIBUTES}/${first.id}/options/${wrongOptId}`, {
          text: "Nope",
        }),
      ).toEqual({ body: { error: "Attribute option not found" }, status: 404 });
      // single-assignment-ignore: API DELETE request, not a Map
      const missingDel = await api.delete(
        `${ATTRIBUTES}/${first.id}/options/${wrongOptId}`,
        { confirm_identifier: "Online" },
      );
      expect(missingDel).toEqual({
        body: { error: "Attribute option not found" },
        status: 404,
      });
    }
    expect(
      v
        .parse(
          AttributeEnvelope,
          (await api.get(`${ATTRIBUTES}/${second.id}`)).body,
        )
        .attribute.options.map((o) => o.text),
    ).toEqual(["Online"]);

    // Deleting one option removes only that option and its listing link, keeping sibling options.
    // single-assignment-ignore: API DELETE request, not a Map
    const deletedOpt = await api.delete(
      `${ATTRIBUTES}/${first.id}/options/${easy.id}`,
      { confirm_identifier: "Beginner" },
    );
    expect([deletedOpt.status, deletedOpt.body]).toEqual([
      200,
      { status: "ok" },
    ]);
    expect(await selectionOf(api, listing)).toEqual([hard.id]);
    expect(
      v
        .parse(
          AttributeEnvelope,
          (await api.get(`${ATTRIBUTES}/${first.id}`)).body,
        )
        .attribute.options.map((o) => o.text),
    ).toEqual(["Hard"]);

    // Deleting an attribute cascades its options and listing links.
    // single-assignment-ignore: API DELETE request, not a Map
    const deletedAttr = await api.delete(`${ATTRIBUTES}/${first.id}`, {
      confirm_identifier: "Skill Level",
    });
    expect([deletedAttr.status, deletedAttr.body]).toEqual([
      200,
      { status: "ok" },
    ]);
    expect((await api.get(`${ATTRIBUTES}/${first.id}`)).status).toBe(404);
    expect(await selectionOf(api, listing)).toEqual([]);

    // Owner cookie+CSRF auth works on GET, POST attribute, and POST option; HTML create is visible via API.
    const sessionApi = createSessionApi(
      inProcess,
      app.cookieHeader(),
      await formToken(app),
    );
    expect((await sessionApi.get(ATTRIBUTES)).status).toBe(200);
    const cookieAttr = await sessionApi.post(ATTRIBUTES, {
      name: "Cookie Attr",
    });
    expect(cookieAttr.status).toBe(201);
    const cookieAttrId = v.parse(AttributeEnvelope, cookieAttr.body).attribute
      .id;
    expect(
      (
        await sessionApi.post(`${ATTRIBUTES}/${cookieAttrId}/options`, {
          text: "Cookie Opt",
        })
      ).status,
    ).toBe(201);
    expect(
      v
        .parse(
          AttributeEnvelope,
          (await api.get(`${ATTRIBUTES}/${cookieAttrId}`)).body,
        )
        .attribute.options.map((o) => o.text),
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
      v
        .parse(AttributeListEnvelope, (await api.get(ATTRIBUTES)).body)
        .attributes.map((a) => a.name),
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
