/**
 * What a test reads from the pages of a record: the rows of its list, the
 * error that a page shows, and the fieldsets of its form.
 */

import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import { type Api, expectApiError } from "#test/blackbox/api.ts";
import type { App, Fields, Page } from "#test/blackbox/driver.ts";
import { boxText, followTo } from "#test/blackbox/settings.ts";
import { optionValue } from "#test-utils/test-browser/forms.ts";
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";
import { cellText, pageText } from "#test-utils/test-browser/parsing.ts";

/** Each data row and its own cells, in the order that the page shows them. */
export const recordRows = (scope: PageScope) =>
  Array.from(pageRoot(scope).querySelectorAll("tr"), (row) => ({
    cells: Array.from(row.children).filter((child) => child.localName === "td"),
    row,
  })).filter(({ cells }) => cells.length > 0);

/** Cell text keeps adjacent inline fragments together, as in a unit of measure. */
export const pageRows = (scope: PageScope): string[][] =>
  recordRows(scope).map(({ cells }) => cells.map(cellText));

/** Cell text of every data row on `path`. */
export const listRows = async (app: App, path: string): Promise<string[][]> =>
  pageRows(await app.get(path));

/** The labelled facts in the record rail, apart from its task panels. */
export const recordFacts = (scope: PageScope): Record<string, string> =>
  Object.fromEntries(
    Array.from(pageRoot(scope).querySelectorAll("aside dt"), (label) => [
      pageText(label),
      pageText(label.nextElementSibling!),
    ]),
  );

/** The task panel with this heading on the served page. */
export const recordPanel = (scope: PageScope, title: string) =>
  requireValue(
    [...pageRoot(scope).querySelectorAll("section.panel")].find(
      (panel) => panel.querySelector("header h3")?.textContent === title,
    ),
    `The record does not show ${title}`,
  );

/** The first error that a page shows. Undefined when it shows none. */
export const errorOn = (page: Page): string | undefined => {
  const error = pageRoot(page).querySelector("div.error");
  return error ? pageText(error) : undefined;
};

/** Each fieldset of a page: its legend, and the name of each box in it. */
export const fieldsetsOf = (scope: PageScope): [string, string[]][] =>
  Array.from(pageRoot(scope).querySelectorAll("fieldset")).flatMap<
    [string, string[]]
  >((fieldset) => {
    const legend = Array.from(fieldset.children).find(
      (child) => child.localName === "legend",
    );
    if (!legend) return [];
    const controls = Array.from(
      fieldset.querySelectorAll("input[name],select[name],textarea[name]"),
    ).filter((control) => control.closest("fieldset") === fieldset);
    return [
      [
        pageText(legend),
        controls.map((control) => control.getAttribute("name")!),
      ],
    ];
  });

/** The forms of the record whose list is at `list`: the add form, the Edit
 *  tab of one row, and the delete form of one row. */
export const recordForms = (list: string) => ({
  add: (app: App, fields: Fields): Promise<Page> =>
    app.submit(`${list}/new`, fields, list),
  remove: (app: App, id: number, confirmIdentifier: string): Promise<Page> =>
    app.submit(`${list}/${id}/delete`, { confirmIdentifier }),
  save: (app: App, id: number, fields: Fields): Promise<Page> =>
    app.submit(`${list}/${id}/edit`, fields),
});

/** Submit invalid form fields, assert 400 with `message` (and optional extra
 *  text), and confirm every non-empty submitted box stays populated. */
export const expectRefusedForm = async (
  app: App,
  path: string,
  fields: Record<string, string>,
  message: string,
  options: { action?: string; alsoContains?: string } = {},
): Promise<Page> => {
  const bad = await app.submit(path, fields, options.action);
  expect(bad.status).toBe(400);
  expect(bad.html).toContain(message);
  if (options.alsoContains !== undefined) {
    expect(bad.html).toContain(options.alsoContains);
  }
  for (const [name, value] of Object.entries(fields)) {
    if (value !== "") expect(boxText(bad.html, name)).toBe(value);
  }
  return bad;
};

/** Send invalid API write bodies, assert `[400, { error }]` for each, and
 *  optionally verify `GET unchangedPath` still matches the pre-refusal body. */
export const expectRefusedApiWrites = async (
  api: Api,
  method: "POST" | "PUT",
  path: string,
  cases: readonly (readonly [Record<string, unknown>, string])[],
  unchangedPath?: string,
): Promise<void> => {
  const before =
    unchangedPath === undefined
      ? undefined
      : (await api.get(unchangedPath)).body;
  for (const [body, error] of cases) {
    const res =
      method === "POST"
        ? await api.post(path, body)
        : await api.put(path, body);
    expect([res.status, res.body]).toEqual([400, { error }]);
  }
  if (unchangedPath !== undefined) {
    expect((await api.get(unchangedPath)).body).toEqual(before);
  }
};

/** Assert every label appears in `html` in strictly increasing order. */
export const expectOrder = (html: string, labels: readonly string[]): void => {
  const positions = labels.map((label) => html.indexOf(label));
  for (const [index, position] of positions.entries()) {
    expect(position).toBeGreaterThan(-1);
    if (index > 0) expect(positions[index - 1]).toBeLessThan(position);
  }
};

/** Submit invalid PRG form cases, asserting each redirects to `redirectPath` with its flash message. */
export const expectFlashRefusals = async (
  app: App,
  formPath: string,
  redirectPath: string,
  cases: readonly (readonly [Fields, string])[],
  action?: string,
): Promise<void> => {
  for (const [fields, flash] of cases) {
    await followTo(
      app,
      await app.submit(formPath, fields, action),
      redirectPath,
      flash,
      "error",
    );
  }
};

/** Verify missing and cross-parent child IDs return 404 on PUT and DELETE without altering either parent. */
export const expectChildNotFound = async (
  api: Api,
  {
    childSegment,
    error,
    foreignChildId,
    otherParentPath,
    parentPath,
    putBody,
  }: {
    childSegment: string;
    error: string;
    foreignChildId: number;
    otherParentPath: string;
    parentPath: string;
    putBody: Record<string, unknown>;
  },
): Promise<void> => {
  const beforeParent = (await api.get(parentPath)).body;
  const beforeOther = (await api.get(otherParentPath)).body;
  for (const badId of [999999, foreignChildId]) {
    const childPath = `${parentPath}/${childSegment}/${badId}`;
    expectApiError(await api.put(childPath, putBody), 404, error);
    expectApiError(
      await api.del(childPath, { confirm_identifier: "Nope" }),
      404,
      error,
    );
  }
  expect((await api.get(parentPath)).body).toEqual(beforeParent);
  expect((await api.get(otherParentPath)).body).toEqual(beforeOther);
};

/** Values of all checkboxes named `name`, and which ones carry `checked`. */
export const checkboxValues = (
  scope: PageScope,
  name: string,
): { all: string[]; checked: string[] } => {
  const boxes = Array.from(
    pageRoot(scope).querySelectorAll(`input[type="checkbox"][name="${name}"]`),
  );
  const boxValue = (el: Element): string =>
    requireValue(el.getAttribute("value"), `Checkbox "${name}" has no value.`);
  return {
    all: boxes.map(boxValue),
    checked: boxes.filter((el) => el.hasAttribute("checked")).map(boxValue),
  };
};

/** Selected option value of `<select name="…">`, or null when no option carries `selected`. */
export const selectedValue = (
  scope: PageScope,
  name: string,
): string | null => {
  const select = requireValue(
    pageRoot(scope).querySelector(`select[name="${name}"]`),
    `The page shows no select "${name}".`,
  );
  const selected = select.querySelector("option[selected]");
  return selected ? optionValue(selected) : null;
};

/** `[value, label]` pairs of `<select name="…">`. */
export const selectChoices = (
  scope: PageScope,
  name: string,
): [string, string][] =>
  Array.from(
    requireValue(
      pageRoot(scope).querySelector(`select[name="${name}"]`),
      `The page shows no select "${name}".`,
    ).querySelectorAll("option"),
    (opt) => [optionValue(opt), pageText(opt)],
  );

/** Assert every `name -> value` entry matches `boxText(html, name)`. */
export const expectBoxes = (
  html: string,
  expected: Record<string, string>,
): void => {
  for (const [name, value] of Object.entries(expected)) {
    expect(boxText(html, name)).toBe(value);
  }
};

/** Assert none of `absent` appear in `text`. */
export const expectAbsentAll = (
  text: string,
  absent: readonly string[],
): void => {
  for (const needle of absent) expect(text).not.toContain(needle);
};

/** Decoded plain-text message cell of each row on `/admin/log`, newest first. */
export const activityLogEntries = async (app: App): Promise<string[]> =>
  (await listRows(app, "/admin/log")).map((row) =>
    requireValue(row[1], "Activity log row has no message cell."),
  );
