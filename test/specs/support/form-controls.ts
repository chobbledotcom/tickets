/**
 * Somebody filling a page's form in and sending it. What the page offers is
 * read by `form-controls/reading.ts`, and whether a value could really be sent
 * is judged by `form-controls/rules.ts`; this file is the sending itself, for
 * the stories.
 */

import { assert } from "@std/assert";
import { t } from "#i18n";
import {
  boxOffered,
  checkboxValueOffered,
} from "#test/specs/support/form-controls/reading.ts";
import {
  expectCanReallySend,
  expectCanReallyTick,
  expectNothingInsistedIsEmpty,
} from "#test/specs/support/form-controls/rules.ts";
import type { SelectedForm } from "#test-utils/test-browser/pressing.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

type FillsInForms = Pick<TestBrowser, "selectForm" | "sendSelectedForm">;

/** Taking a thing down needs those, plus a way in and the words it lands on. */
export interface TakesThingsDown extends FillsInForms {
  clickLink(text: string): Promise<void>;
  readonly pageText: string;
}

/** What somebody sends through a form: the values they type, the button they
 * press, and any boxes they tick. Declared once so a wrapper that adds to a
 * send — keeping what the site said back, say — takes the same shape without
 * restating it. */
export type SendingAForm = [
  values: Record<string, string>,
  buttonText: string,
  ticked?: Record<string, string[]> | string[],
];

/** Read the overrides from the same form that the button submits. */
export const sendFromButton = (
  browser: FillsInForms,
  buttonText: string,
  fieldNames: string[],
  fill: (form: HTMLFormElement) => Record<string, string | string[]>,
): Promise<void> => {
  const selected = browser.selectForm(buttonText, fieldNames);
  return browser.sendSelectedForm(selected, fill(selected.form));
};

type FieldOverrides = [values: SendingAForm[0], ticked?: SendingAForm[2]];

const checkedFields = (
  form: HTMLFormElement,
  ...[values, boxes = {}]: FieldOverrides
): Record<string, string | string[]> => {
  // A named box takes its value from the form that the browser will send.
  const ticked = Array.isArray(boxes)
    ? Object.fromEntries(
        boxes.map((box) => [box, [checkboxValueOffered(form, box)]]),
      )
    : boxes;
  expectCanReallySend(form, values);
  expectCanReallyTick(form, ticked);
  expectNothingInsistedIsEmpty(form, values);
  return { ...values, ...ticked };
};

export const fillSelectedAndSend = async (
  browser: FillsInForms,
  selected: SelectedForm,
  ...overrides: FieldOverrides
): Promise<void> =>
  await browser.sendSelectedForm(
    selected,
    checkedFields(selected.form, ...overrides),
  );

export const fillInAndSend = async (
  browser: FillsInForms,
  ...[values, buttonText, ticked = {}]: SendingAForm
): Promise<void> => {
  const selected = browser.selectForm(buttonText, [
    ...Object.keys(values),
    ...(Array.isArray(ticked) ? ticked : Object.keys(ticked)),
  ]);
  await fillSelectedAndSend(browser, selected, values, ticked);
};

/** Tick or clear one box on the page in front of the browser and save it.
 * The box's own value is read off the page, and a tick only lands when the
 * box started clear, a clear only when it started ticked — so a save that
 * silently dropped the box fails here. */
export const sendOneBox = async (
  browser: FillsInForms,
  field: string,
  tick: boolean,
): Promise<void> =>
  await sendFromButton(browser, t("common.save_changes"), [field], (form) => {
    const box = boxOffered(form, field);
    assert(tick ? !box.ticked : box.ticked);
    return checkedFields(form, {}, { [field]: tick ? [box.value] : [] });
  });

/** Somebody takes a thing down from its own admin page, typing its name to
 * confirm. Every way in is followed rather than built: the delete link lives
 * behind the page's Actions tab, so a thing whose page stopped offering either
 * one is a thing nobody could take down, and the story fails with them. */
export const takeDownFromActions = async (
  browser: TakesThingsDown,
  typed: string,
  labelled: { deleteLink: string; submit: string },
): Promise<string> => {
  await browser.clickLink(t("entity.tab.actions"));
  await browser.clickLink(labelled.deleteLink);
  await fillInAndSend(browser, { confirmIdentifier: typed }, labelled.submit);
  return browser.pageText;
};
