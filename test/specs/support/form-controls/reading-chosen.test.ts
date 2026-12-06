/**
 * Reading what a served page has already picked: the option a dropdown marks
 * as selected, and the answer a question already has ticked. The refused-order
 * stories lean on these to prove a refusal hands back what was typed.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  answerTicked,
  choicesOffered,
  optionChosen,
  optionMarkedChosen,
  optionsOffered,
} from "#test/specs/support/form-controls/reading.ts";

const chooser = (options: string): string =>
  `<select name="date">${options}</select>`;

describe("optionMarkedChosen", () => {
  it("gives the marked option's attributes", () => {
    expect(
      optionMarkedChosen('<option value="1"><option value="2" selected>'),
    ).toBe('value="2" selected');
  });

  it("gives null when no option is marked", () => {
    expect(optionMarkedChosen('<option value="1"><option value="2">')).toBe(
      null,
    );
  });
});

describe("optionChosen", () => {
  const chosenDate = (html: string): string | null =>
    optionChosen(html, "date");

  it("gives the value the dropdown has already picked", () => {
    expect(
      chosenDate(chooser('<option value="a"><option value="b" selected>')),
    ).toBe("b");
  });

  it("gives null when the dropdown has picked nothing", () => {
    expect(chosenDate(chooser('<option value="a"><option value="b">'))).toBe(
      null,
    );
  });

  it("reads a marked option with no value of its own as empty", () => {
    expect(chosenDate(chooser("<option selected>Pick</option>"))).toBe("");
  });

  it("every dropdown reader throws when the page has no such dropdown", () => {
    for (const reader of [optionChosen, optionsOffered, choicesOffered]) {
      expect(() => reader("<p>No form here</p>", "date")).toThrow(
        "The page offers no date to choose",
      );
    }
  });
});

describe("answerTicked", () => {
  it("gives the ticked answer's value", () => {
    expect(
      answerTicked(
        '<input type="radio" name="question_1" value="4">' +
          '<input type="radio" name="question_1" value="5" checked>',
        "question_1",
      ),
    ).toBe("5");
  });

  it("gives null when nothing is ticked", () => {
    expect(
      answerTicked(
        '<input type="radio" name="question_1" value="4">',
        "question_1",
      ),
    ).toBe(null);
  });

  it("ignores a tick on some other question", () => {
    expect(
      answerTicked(
        '<input type="radio" name="question_2" value="4" checked>',
        "question_1",
      ),
    ).toBe(null);
  });

  it("reads a ticked answer with no value as the browser's own word", () => {
    expect(
      answerTicked(
        '<input type="radio" name="question_1" checked>',
        "question_1",
      ),
    ).toBe("on");
  });
});
