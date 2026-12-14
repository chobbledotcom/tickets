import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { createApi } from "#test/blackbox/api.ts";
import { createApp } from "#test/blackbox/driver.ts";
import { labelsOfKind } from "#test/blackbox/record-labels-faces.ts";
import {
  errorOn,
  expectRefusedApiWrites,
  expectRefusedForm,
  fieldsetsOf,
  listRows,
} from "#test/blackbox/record-pages.ts";
import { idOf } from "#test/blackbox/redirects.ts";

describe("the records a page shows", () => {
  it("reads record labels after the menu and stops at the first editor template", () => {
    const list = "<nav><h1>Menu</h1></nav><h1>Bookings</h1>";
    expect(labelsOfKind(list, "h1")).toBe("Bookings");
    expect(
      labelsOfKind(`${list}<template></template><h1>Editor</h1>`, "h1"),
    ).toBe("Bookings");
  });

  it("takes the redirect ID from its own delete link, not one in a nested row", async () => {
    const html = `<table><tr><td>/from</td><td><a href="/to">Destination</a>
      <table><tr><td><a href="/admin/redirects/12/delete">Delete nested</a></td></tr></table>
      <a href="/admin/redirects/23/delete">Delete this redirect</a></td></tr></table>`;
    const app = createApp(() => Promise.resolve(new Response(html)));
    expect(await idOf(app, "/from")).toBe(23);
  });

  it("keeps the boxes of nested and adjacent fieldsets with their own legends", () => {
    expect(
      fieldsetsOf(`<form>
      <fieldset><legend>Kit &amp; tools</legend>
        <input name="kit">
        <fieldset><legend>Member</legend><textarea name="note"></textarea></fieldset>
        <select name="size"></select>
      </fieldset>
      <fieldset><legend>Payment</legend><input name="amount"></fieldset>
      <fieldset><input name="unlabelled"></fieldset>
    </form>`),
    ).toEqual([
      ["Kit & tools", ["kit", "size"]],
      ["Member", ["note"]],
      ["Payment", ["amount"]],
    ]);
  });

  it("reads the first error message, not an error code stored in the record", async () => {
    const reports = await Promise.all(
      ["", '<div class="error">Name required</div>'].map(async (message) => {
        const html = `<div class="error-code">E06</div>${message}`;
        const app = createApp(() => Promise.resolve(new Response(html)));
        return errorOn(await app.get("/items"));
      }),
    );
    expect(reports).toEqual([undefined, "Name required"]);
  });

  it("reads each record's own cells, including inline parts of one value", async () => {
    const html = `<table>
      <tr><th>Item</th><th>Volume</th></tr>
      <tr class="record"><td><a href="/kit">Kit &amp;amp; bed</a></td><td>2 m<sup>3</sup></td></tr>
      <tr><td>Tent<table><tr><td>Pegs</td><td>1 L</td></tr></table></td><td>3 m<sup>3</sup></td></tr>
    </table>`;
    const app = createApp(() => Promise.resolve(new Response(html)));
    expect(await listRows(app, "/items")).toEqual([
      ["Kit &amp; bed", "2 m3"],
      ["Tent", "3 m3"],
      ["Pegs", "1 L"],
    ]);
  });

  it("checks refused form submissions with preserved values and optional extra text", async () => {
    const app = createApp((request) =>
      Promise.resolve(
        request.method === "GET"
          ? new Response(
              '<form method="POST" action="/items"><input name="name"><input name="code"></form>',
            )
          : new Response(
              '<div class="error">Name is required</div><p>Existing row</p><input name="name" value=""><input name="code" value="A1">',
              { status: 400 },
            ),
      ),
    );
    await expectRefusedForm(
      app,
      "/items",
      { code: "A1", name: "" },
      "Name is required",
    );
    await expectRefusedForm(
      app,
      "/items/new",
      { code: "A1" },
      "Name is required",
      { action: "/items", alsoContains: "Existing row" },
    );
  });

  it("checks refused API writes for both POST and PUT, with and without an unchanged GET check", async () => {
    const api = createApi(
      (request) =>
        Promise.resolve(
          request.method === "GET"
            ? new Response('{"item":{"id":1,"name":"Kept"}}', { status: 200 })
            : new Response(`{"error":"Bad ${request.method}"}`, {
                status: 400,
              }),
        ),
      "k1",
    );
    await expectRefusedApiWrites(api, "POST", "/items", [
      [{ name: "" }, "Bad POST"],
    ]);
    await expectRefusedApiWrites(
      api,
      "PUT",
      "/items/1",
      [[{ name: "" }, "Bad PUT"]],
      "/items/1",
    );
  });
});
