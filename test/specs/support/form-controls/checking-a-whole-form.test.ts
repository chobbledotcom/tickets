/**
 * Checking a whole form's worth of values at once, before any of it is sent.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  expectCanReallySend,
  expectNothingInsistedIsEmpty,
} from "#test/specs/support/form-controls/rules.ts";

describe("checking a whole form's worth of values at once", () => {
  const form =
    '<input name="username" value="">' +
    '<input name="max_attendees" type="number" min="1" max="10">';

  it("passes when every value could really be sent", () => {
    expectCanReallySend(form, { max_attendees: "5", username: "sam" });
  });

  it("names the first box that could not carry its value", () => {
    expect(() =>
      expectCanReallySend(form, { max_attendees: "50", username: "sam" }),
    ).toThrow("the max_attendees box takes nothing above 10");
  });

  it("fails on a box the page never offered", () => {
    expect(() => expectCanReallySend(form, { webhook_url: "x" })).toThrow(
      "the page has no webhook_url to fill in",
    );
  });
});

describe("what an untouched dropdown holds", () => {
  const expectEmptyDropdownRefused = (selectHtml: string, field: string) => {
    expect(() => expectNothingInsistedIsEmpty(selectHtml, {})).toThrow(
      `The ${field} box must be filled in to send the form`,
    );
  };

  it("an insisted dropdown holds the option the page marked", () => {
    expectNothingInsistedIsEmpty(
      '<select name="tier" required><option value="">Pick</option><option value="gold" selected>Gold</option></select>',
      {},
    );
  });

  it("an insisted single-answer dropdown holds its first option", () => {
    expectNothingInsistedIsEmpty(
      '<select name="tier" required><option value="gold">Gold</option></select>',
      {},
    );
  });

  it("a marked option with an explicit empty value holds nothing", () => {
    expectEmptyDropdownRefused(
      '<select name="tier" required><option value="" selected>Pick one</option></select>',
      "tier",
    );
  });

  it("a first option with no value attribute holds its own text", () => {
    expectNothingInsistedIsEmpty(
      '<select name="tier" required><option>Gold</option></select>',
      {},
    );
  });

  it("an insisted many-answer list with nothing marked holds nothing", () => {
    expectEmptyDropdownRefused(
      '<select name="tiers" multiple required><option value="gold">Gold</option></select>',
      "tiers",
    );
  });
});
