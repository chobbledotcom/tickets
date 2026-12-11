/**
 * Deciding whether a visitor could really send a value through a served form.
 * All pure — markup in, answers out — so the rules can be checked directly.
 * Reading the page's controls is `reading.ts`'s job; this file judges what
 * somebody is about to send against what those controls offer.
 */

import { expect } from "@std/expect";
import {
  boxFor,
  boxOffered,
  choicesForQuestion,
  chooserFor,
  requireCheckboxOffered,
  usableCheckboxesOn,
} from "#test/specs/support/form-controls/reading.ts";
import {
  controlsIn,
  isDisabled,
  optionValue,
  selectedOptionsOf,
  usableInputsOfKind,
} from "#test-utils/test-browser/forms.ts";
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";

/** Why a field could not carry a value, or null when it could. Each rule below
 * answers the same question about a different piece of the page, so they share
 * one contract. */
type WhyFieldCannotCarry = (
  box: Element,
  field: string,
  chosen: string,
) => string | null;

/** Why a number box will not take this number, or null when it will. A box that
 * only accepts 1 to 3 cannot send 5, however happily a post carrying 5 is
 * accepted. */
const whyNumberIsOutOfRange: WhyFieldCannotCarry = (box, field, chosen) => {
  const number = Number(chosen);
  // An empty box, or anything that is not a number, has no range to break.
  if (chosen === "" || !Number.isFinite(number)) return null;
  const least = box.getAttribute("min");
  if (least !== null && number < Number(least)) {
    return `the ${field} box takes nothing below ${least}`;
  }
  const most = box.getAttribute("max");
  if (most !== null && number > Number(most)) {
    return `the ${field} box takes nothing above ${most}`;
  }
  return null;
};

/** Why a box will not take this many characters, or null when it will. A box
 * that asks for at least eight cannot send five, however happily a post
 * carrying five is accepted. */
const whyTextIsTooShort: WhyFieldCannotCarry = (box, field, chosen) => {
  const least = box.getAttribute("minlength");
  // An empty box is answered by the required rule, which says something more
  // useful than "too short".
  if (least === null || chosen === "" || chosen.length >= Number(least)) {
    return null;
  }
  return `the ${field} box takes nothing shorter than ${least} characters`;
};

/** Why a box will not take text of this shape, or null when it will. A box
 * that asks for a letter or digit first cannot send "-ada", however happily a
 * post carrying one is accepted. A browser matches the whole value against the
 * shape and never matches an empty one, so an empty box stays the required
 * rule's answer. */
const whyTextBreaksPattern: WhyFieldCannotCarry = (box, field, chosen) => {
  const shape = box.getAttribute("pattern");
  if (shape === null || chosen === "") return null;
  return new RegExp(`^(?:${shape})$`, "v").test(chosen)
    ? null
    : `the ${field} box takes nothing the shape "${shape}" refuses`;
};

/** Why one box on the page could not carry this value. */
const whyBoxCannotCarry: WhyFieldCannotCarry = (box, field, chosen) => {
  if (isDisabled(box)) return `the ${field} box is switched off`;
  if (box.hasAttribute("readonly")) return `the ${field} box cannot be changed`;
  // A browser will not submit a form that leaves a required box empty, so
  // "send nothing here" is only a real answer when the box is optional.
  if (chosen === "" && box.hasAttribute("required")) {
    return `the ${field} box must be filled in`;
  }
  if (
    box.matches('input[type="hidden" i]') &&
    (box.getAttribute("value") ?? "") !== chosen
  ) {
    return `the ${field} box is fixed at something other than "${chosen}"`;
  }
  return (
    whyTextIsTooShort(box, field, chosen) ??
    whyTextBreaksPattern(box, field, chosen) ??
    whyNumberIsOutOfRange(box, field, chosen)
  );
};

/**
 * Why a visitor could not send this value through the page's own control, or
 * null when they could. A control must be rendered, not switched off or
 * read-only, and able to carry the value: a dropdown has to offer it as a
 * usable option, a hidden box has to already hold it because the visitor cannot
 * type over one, and a number box has to accept it within its own limits.
 */
export const whyValueCannotBeSent = (
  page: PageScope,
  field: string,
  chosen: string,
): string | null => {
  const html = pageRoot(page);
  const chooser = chooserFor(html, field);
  if (chooser) {
    if (isDisabled(chooser)) {
      return `the ${field} chooser is switched off`;
    }
    // Only the option being picked matters — a placeholder switched off
    // elsewhere in the list is normal and says nothing about this choice.
    const option = Array.from(chooser.querySelectorAll("option")).find(
      (item) => optionValue(item) === chosen,
    );
    if (!option) return `the ${field} chooser does not offer "${chosen}"`;
    if (isDisabled(option)) {
      return `the ${field} option "${chosen}" is switched off`;
    }
    return null;
  }
  // A question is picked from, not typed into, so the answer has to be one of
  // the choices really on offer — otherwise a story could keep answering with
  // a choice the page stopped rendering, or switched off.
  const choices = choicesForQuestion(html, field);
  if (choices.length > 0) {
    return choices.includes(chosen)
      ? null
      : `the ${field} question does not offer "${chosen}" (offered: ${choices.join(", ")})`;
  }
  const box = boxFor(html, field);
  if (!box) return `the page has no ${field} to fill in`;
  return whyBoxCannotCarry(box, field, chosen);
};

/** One rule about a send: the markup somebody was served and the values they
 * are about to type into it, checked together. Throws when the two make a send
 * nobody could really have made. */
type ChecksASend = (page: PageScope, values: Record<string, string>) => void;

/** Everything somebody is about to send has to be something they could really
 * type or pick on the page in front of them, so a story cannot post a value no
 * real browser would have offered. */
export const expectCanReallySend: ChecksASend = (page, values) => {
  const html = pageRoot(page);
  for (const [field, chosen] of Object.entries(values)) {
    expect(whyValueCannotBeSent(html, field, chosen)).toBeNull();
  }
};

/** Every box somebody is about to tick — and every box they are about to leave
 * clear — has to be one the page really offers them. A field sent as an empty
 * list is a box deliberately left alone, so the page still has to have it: a
 * form that lost the box altogether would otherwise look the same as one whose
 * box was never ticked.
 *
 * Then every box the page insists on has to end up ticked, the ones the story
 * named and the ones it never mentioned alike. A browser will not send a form
 * with a required box clear, so a send that left one out is a send nobody could
 * have made, and a story allowed to make it would be proving the site accepts
 * something no visitor could give it. A field the story named says what is sent
 * for it; a field it did not leaves the page's own ticks standing. */
export const expectCanReallyTick = (
  page: PageScope,
  ticked: Record<string, string[]>,
): void => {
  const html = pageRoot(page);
  for (const [field, values] of Object.entries(ticked)) {
    // Asked for its own sake: the answer is thrown away, the loud failure when
    // the page offers no such box is the whole point.
    if (values.length === 0) boxOffered(html, field);
    for (const value of values) requireCheckboxOffered(html, field, value);
  }
  for (const box of usableCheckboxesOn(html).filter((one) => one.insisted)) {
    const sending = ticked[box.field] ?? (box.ticked ? [box.value] : []);
    if (!sending.includes(box.value)) {
      throw new Error(`The ${box.field} box must be ticked to send the form`);
    }
  }
};

/** A required radio can be answered by any enabled choice with the same name. */
const filledRadioGroups = (page: PageScope): Set<string> =>
  new Set(
    usableInputsOfKind(page, "radio")
      .filter((input) => input.checked)
      .map((input) => input.name),
  );

/** Check each required control separately, even if several have the same name. */
const hasAnswer = (control: Element, radios: Set<string>): boolean => {
  if (control.localName === "select") {
    return selectedOptionsOf(control).some(
      (option) => optionValue(option) !== "",
    );
  }
  if (control.localName === "textarea")
    return control.textContent.trim() !== "";
  if (control.matches('input[type="radio" i]'))
    return radios.has(control.getAttribute("name")!);
  return (control.getAttribute("value") ?? "") !== "";
};

/** Every control the page insists on has to end up carrying something, the ones
 * the story filled in and the ones it never mentioned alike. A browser will not
 * send a form with a required box empty, so a send that left one blank is a send
 * nobody could have made. A field the story named says what is sent for it; a
 * field it did not leaves whatever the page itself put there. */
export const expectNothingInsistedIsEmpty: ChecksASend = (page, values) => {
  const root = pageRoot(page);
  const radios = filledRadioGroups(root);
  for (const control of controlsIn(root)) {
    const field = control.getAttribute("name");
    if (
      !field ||
      !control.hasAttribute("required") ||
      isDisabled(control) ||
      control.matches('button,input[type="checkbox" i],input[type="hidden" i]')
    )
      continue;
    if (
      Object.hasOwn(values, field)
        ? values[field] === ""
        : !hasAnswer(control, radios)
    ) {
      throw new Error(`The ${field} box must be filled in to send the form`);
    }
  }
};
