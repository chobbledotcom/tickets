/**
 * What a test reads from the pages of a record: the rows of its list, the
 * error that a page shows, and the fieldsets of its form.
 */

import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import type { Api } from "#test/blackbox/api.ts";
import type { App, Fields, Page } from "#test/blackbox/driver.ts";
import { boxText } from "#test/blackbox/settings.ts";
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";
import { cellText, pageText } from "#test-utils/test-browser/parsing.ts";

/** Each data row and its own cells, in the order that the page shows them. */
export const recordRows = (scope: PageScope) =>
  Array.from(pageRoot(scope).querySelectorAll("tr"), (row) => ({
    cells: Array.from(row.children).filter((child) => child.localName === "td"),
    row,
  })).filter(({ cells }) => cells.length > 0);

/** Cell text keeps adjacent inline fragments together, as in a unit of measure. */
export const listRows = async (app: App, path: string): Promise<string[][]> =>
  recordRows(await app.get(path)).map(({ cells }) => cells.map(cellText));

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
