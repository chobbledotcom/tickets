import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { createApp } from "#test/blackbox/driver.ts";
import { errorOn, fieldsetsOf, listRows } from "#test/blackbox/record-pages.ts";

describe("the records a page shows", () => {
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
});
