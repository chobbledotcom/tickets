/**
 * Direct unit tests for the record page routes: the parse step, the edit
 * refusal answers, and the default delete render.
 * The integration suites drive the same pages through real routes; these
 * mirror the branches a single record's fake supplies.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { recordPages } from "#shared/rest/record-pages.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  callRoute,
  createAs,
  editAs,
  editUrl,
  expectRedirect,
  form,
  formRequest,
  type Input,
  type PagesConfig,
  pagesFor,
  recordWith,
  refusedWrite,
  type Shape,
  toInput,
  type Values,
} from "#test-utils/record-pages.ts";
import { mockRequest } from "#test-utils/request.ts";
import { testCookie } from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";

describeWithEnv("the record page routes", { db: true }, () => {
  it("a create that writes no row answers the 404 page", async () => {
    const notFound = () => Promise.resolve({ kind: "not-found" as const });

    expect((await createAs(pagesFor({}, { create: notFound }))).status).toBe(
      404,
    );
  });

  it("a create that writes a row redirects to its save page", async () => {
    expectRedirect(await createAs(pagesFor()), "/admin/holidays/9");
  });

  it("a create form with no mapper refuses the submission", async () => {
    const pages = recordPages<Shape, Values>(recordWith(), {
      form: form("Widget"),
    });

    await expect(createAs(pages)).rejects.toThrow(
      "The record page declares no form",
    );
  });

  it("a page serves only the routes its config can answer", () => {
    const pages = recordPages<Shape, Values>(recordWith(), { toInput });

    expect(Object.keys(pages).toSorted()).toEqual([
      "GET /admin/holidays/:id/delete",
      "POST /admin/holidays/:id/delete",
      "POST /admin/holidays/:id/edit",
    ]);
  });

  it("a page with no create form serves no create route", async () => {
    const pages = recordPages<Shape, Values>(recordWith(), { toInput });

    await expect(createAs(pages)).rejects.toThrow(
      "The pages serve no POST /admin/holidays",
    );
  });

  it("an edit page that declares no mapper refuses the edit", async () => {
    const pages = recordPages<Shape, Values>(recordWith(), {
      editForm: form("Widget"),
      form: form("Widget"),
    });

    await expect(editAs(pages)).rejects.toThrow(
      "The record page declares no edit input mapper",
    );
  });

  it("an edit form without its own mapper uses the create mapper", async () => {
    const updates: [number, Input][] = [];
    const pages = pagesFor(
      { editForm: form("Edited name") },
      {
        update: (id, input) => {
          updates.push([id, input]);
          return Promise.resolve({
            kind: "written",
            row: { id, name: input.name },
          });
        },
      },
    );

    expectRedirect(await editAs(pages), "/admin/holidays/7");
    expect(updates).toEqual([[7, { name: "Edited name" }]]);
  });

  it("an edit hands the record the plan its form names, or none", async () => {
    const plan = { persist: () => Promise.resolve() };
    const planned: unknown[] = [];
    const record = recordWith();
    using _update = stub(record, "update", (_id, _input, given) => {
      planned.push(given);
      return Promise.resolve({ kind: "written", row: { id: 7, name: "W" } });
    });
    const pagesWith = (config: Partial<PagesConfig>) =>
      recordPages(record, { form: form("Widget"), toInput, ...config });

    await editAs(pagesWith({ editPlan: () => Promise.resolve(plan) }));
    await editAs(pagesWith({}));

    expect(planned).toEqual([plan, undefined]);
  });

  it("a refused edit renders in place when the page supplies a renderer", async () => {
    const calls: [number, string][] = [];
    const pages = pagesFor(
      {
        renderEditError: (id, _session, _form, error) => {
          calls.push([id, error]);
          return Promise.resolve(new Response("panel", { status: 400 }));
        },
      },
      { update: refusedWrite },
    );

    const response = await editAs(pages);

    expect(calls).toEqual([[7, "Nope"]]);
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("panel");
  });

  it("a refused edit without a renderer redirects to its edit page", async () => {
    const pages = pagesFor({}, { update: refusedWrite });

    expectRedirect(await editAs(pages), editUrl);
  });

  it("a refused delete returns to the delete page its surface names", async () => {
    await enableFeature("apiKeys");
    const record = recordWith(
      { remove: refusedWrite },
      { surface: { deleteDestination: "apiKeyDelete", list: "apiKeys" } },
    );
    const pages = recordPages(record, { form: form("Widget"), toInput });
    const request = await formRequest("/admin/api-keys/7/delete", {
      confirmIdentifier: "Widget",
    });

    const response = await callRoute(
      pages,
      "POST /admin/api-keys/:apiKeyId/delete",
      request,
      { apiKeyId: 7 },
    );

    expectRedirect(response, "/admin/api-keys/7/delete");
  });

  it("a delete confirmation without a renderer shows an empty page", async () => {
    const cookie = await testCookie();
    const pages = pagesFor();

    const response = await callRoute(
      pages,
      "GET /admin/holidays/:id/delete",
      mockRequest("/admin/holidays/7/delete", { headers: { cookie } }),
      { id: 7 },
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });
});
