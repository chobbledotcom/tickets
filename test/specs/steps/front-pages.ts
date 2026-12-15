import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { openAsNewcomer } from "#test/specs/support/browser.ts";
import { ownerLastTold } from "#test/specs/support/buyer-questions.ts";
import {
  ownerTurnsOrderPageOn,
  ownerWritesContactPage,
  ownerWritesHomepage,
  visitorOnFrontPage,
} from "#test/specs/support/front-pages.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { enablePublicSite } from "#test-utils/settings.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

When(
  "the owner writes a homepage called {string} saying {string}",
  function (this: TicketsWorld, title: string, welcome: string): Promise<void> {
    return ownerWritesHomepage(this, title, welcome);
  },
);

Then(
  "the owner is told the homepage saved",
  function (this: TicketsWorld): void {
    assertStringIncludes(ownerLastTold(this), "Homepage updated");
  },
);

When(
  "the owner writes a contact page saying {string}",
  function (this: TicketsWorld, text: string): Promise<void> {
    return ownerWritesContactPage(this, text);
  },
);

Then(
  "the owner is told the contact page saved",
  function (this: TicketsWorld): void {
    assertStringIncludes(ownerLastTold(this), "Contact page updated");
  },
);

Then("the owner is told the terms saved", function (this: TicketsWorld): void {
  assertStringIncludes(ownerLastTold(this), "Terms and conditions updated");
});

Given("the public site is on", function (this: TicketsWorld): Promise<void> {
  return enablePublicSite();
});

Then(
  "a visitor asking for the order page finds nothing there",
  async function (this: TicketsWorld): Promise<void> {
    expect((await visitorOnFrontPage("/order")).answered).toBe(404);
  },
);

When(
  "the owner turns the order page on, introducing it with {string}",
  function (this: TicketsWorld, intro: string): Promise<void> {
    return ownerTurnsOrderPageOn(this, intro);
  },
);

Then(
  "the front page title is {string}",
  async function (this: TicketsWorld, title: string): Promise<void> {
    const browser = await openAsNewcomer("/");
    expect(pageText(pageRegion(browser.page, "title", "page title"))).toBe(
      title,
    );
    expect(pageRoot(browser.page).querySelector("h1")).toBeNull();
  },
);

Then(
  "a visitor on the front page reads {string}",
  async function (this: TicketsWorld, words: string): Promise<void> {
    const read = await visitorOnFrontPage("/");
    expect(read.answered).toBe(200);
    assertStringIncludes(read.said, words);
  },
);

Then(
  "a visitor on the contact page reads {string}",
  async function (this: TicketsWorld, words: string): Promise<void> {
    const read = await visitorOnFrontPage("/contact");
    expect(read.answered).toBe(200);
    assertStringIncludes(read.said, words);
  },
);

Then(
  "a visitor on the order page reads {string}",
  async function (this: TicketsWorld, words: string): Promise<void> {
    const read = await visitorOnFrontPage("/order");
    expect(read.answered).toBe(200);
    assertStringIncludes(read.said, words);
  },
);
