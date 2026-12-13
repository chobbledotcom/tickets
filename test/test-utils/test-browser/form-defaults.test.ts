import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { extractFormEntries } from "#test-utils/test-browser/forms.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { paramsFromEntries } from "./helpers.ts";

describe("TestBrowser form defaults", () => {
  it("submits checked checkboxes and radios with repeated default values", () => {
    const params = paramsFromEntries(`
      <input type="checkbox" name="features" value="email" checked>
      <input type="checkbox" name="features" value="sms">
      <input type="checkbox" name="features" value="push" checked>
      <input type="checkbox" name="implicit" checked>
      <input type="radio" name="plan" value="basic">
      <input type="radio" name="plan" value="pro" checked>
    `);

    expect(params.getAll("features")).toEqual(["email", "push"]);
    expect(params.get("implicit")).toBe("on");
    expect(params.get("plan")).toBe("pro");
  });

  it("keeps repeated successful text-like, select, and textarea controls", () => {
    const params = paramsFromEntries(`
      <input type="hidden" name="token" value="abc">
      <input name="tag" value="first">
      <input name="tag" value="second">
      <select name="choices" multiple>
        <option value="a" selected>A</option>
        <option value="b">B</option>
        <option value="c" selected>C</option>
      </select>
      <textarea name="notes">Hello &amp; goodbye</textarea>
    `);

    expect(params.get("token")).toBe("abc");
    expect(params.getAll("tag")).toEqual(["first", "second"]);
    expect(params.getAll("choices")).toEqual(["a", "c"]);
    expect(params.get("notes")).toBe("Hello & goodbye");
  });

  it("excludes disabled controls across supported control types", () => {
    const params = paramsFromEntries(`
      <input name="enabled" value="yes">
      <input name="disabled_text" value="no" disabled>
      <input type="hidden" name="disabled_hidden" value="no" disabled>
      <input type="checkbox" name="disabled_checkbox" value="no" checked disabled>
      <input type="radio" name="disabled_radio" value="no" checked disabled>
      <select name="disabled_select" disabled><option value="no" selected>No</option></select>
      <textarea name="disabled_textarea" disabled>No</textarea>
      <button name="ignored" value="no">Submit</button>
    `);

    expect([...params.keys()]).toEqual(["enabled"]);
  });

  it("uses the first enabled option for a single select with no explicit selection", () => {
    const params = paramsFromEntries(`
      <select name="status">
        <option value="disabled" disabled>Disabled</option>
        <option value="draft">Draft</option>
        <option>Published &amp; live</option>
      </select>
    `);

    expect(params.get("status")).toBe("draft");
  });

  it("preserves empty values and ignores non-successful input types", () => {
    const params = paramsFromEntries(`
      <input name="empty" value="">
      <input type="" name="blank_type" value="kept">
      <input type="checkbox" name="empty_checkbox" value="" checked>
      <input type="submit" name="submit_input" value="ignored">
      <input type="file" name="file_input" value="ignored">
      <textarea name="empty_notes"></textarea>
      <select name="choices" multiple>
        <option value="enabled" selected>Enabled</option>
        <option value="disabled" selected disabled>Disabled</option>
      </select>
    `);

    expect(params.get("empty")).toBe("");
    expect(params.get("blank_type")).toBe("kept");
    expect(params.get("empty_checkbox")).toBe("");
    expect(params.has("submit_input")).toBe(false);
    expect(params.has("file_input")).toBe(false);
    expect(params.get("empty_notes")).toBe("");
    expect(params.getAll("choices")).toEqual(["enabled"]);
  });

  it("drops exactly one initial newline from a textarea", () => {
    expect(
      paramsFromEntries("<textarea name=note>\n\nHello</textarea>").get("note"),
    ).toBe("\nHello");
  });

  it("skips disabled option groups without replacing an explicit disabled choice", () => {
    const params = paramsFromEntries(`
      <select name="default"><optgroup disabled><option>A</option></optgroup>
        <option>Open &amp; ready</option></select>
      <select name="disabled"><optgroup disabled><option selected>A</option></optgroup>
        <option>Available</option></select>
      <select multiple name="empty"><option>Available</option></select>
    `);
    expect([...params]).toEqual([["default", "Open & ready"]]);
  });

  it("reads quoted delimiters and ignores control markup inside a comment", () => {
    const params = paramsFromEntries(`
      <!-- <input name=ghost value=fake> -->
      <input name='a&gt;b' value='A > B &amp;amp; C'>
    `);
    expect([...params]).toEqual([["a>b", "A > B &amp; C"]]);
  });

  it("matches form IDs inside the retained subtree, not the old page", () => {
    const page = pageRoot(`
      <form id="filter"><input name="source" value="outside"></form>
      <section>
        <span id="decoy"></span>
        <form id="filter"><input form="filter" name="source" value="inside"></form>
        <input form="filter" name="source" value="nearby">
      </section>
    `);
    const section = page.querySelector("section")!;
    const form = section.querySelector("form")!;
    expect(extractFormEntries(form)).toEqual([]);
    section.remove();
    expect(extractFormEntries(form)).toEqual([
      ["source", "inside"],
      ["source", "nearby"],
    ]);
    const standalone = form.cloneNode(true) as HTMLFormElement;
    expect(extractFormEntries(standalone)).toEqual([["source", "inside"]]);
  });
});
