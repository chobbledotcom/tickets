import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { TestBrowser } from "#test-utils/test-browser.ts";
import { useHandler } from "./helpers.ts";

it("keeps selections from two visits separate even when the server repeats the same page", async () => {
  const browser = new TestBrowser();
  const html = '<form action="/save"><button>Save</button></form>';
  useHandler(browser, () => new Response(html));
  await browser.visit("/edit");
  const previous = browser.selectForm("Save");
  await browser.visit("/edit");
  previous.form.querySelector("button")?.remove();
  expect(browser.selectForm("Save").action).toBe("/save");
});
