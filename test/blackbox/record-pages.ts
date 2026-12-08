/**
 * What a test reads from the pages of a record: the rows of its list, the
 * error that a page shows, and the fieldsets of its form.
 */

import type { App, Fields, Page } from "#test/blackbox/driver.ts";
import { decodeEntities } from "#test-utils/test-browser/parsing.ts";

/** The text of each cell of the list at `path`, row by row. */
export const listRows = async (app: App, path: string): Promise<string[][]> => {
  const { html } = await app.get(path);
  return [...html.matchAll(/<tr>(<td>.*?)<\/tr>/g)].map(([, row]) =>
    [...row!.matchAll(/<td>(.*?)<\/td>/g)].map(([, cell]) =>
      decodeEntities(cell!.replace(/<[^>]+>/g, "")),
    ),
  );
};

/** The first error that a page shows. Undefined when it shows none. */
export const errorOn = ({ html }: Page): string | undefined =>
  [...html.matchAll(/<div [^>]*class="error"[^>]*>([^<]*)<\/div>/g)].map(
    ([, text]) => decodeEntities(text!),
  )[0];

/** Each fieldset of a page: its legend, and the name of each box in it. */
export const fieldsetsOf = ({ html }: Page): [string, string[]][] =>
  [
    ...html.matchAll(
      /<fieldset[^>]*><legend>([^<]+)<\/legend>(.*?)<\/fieldset>/gs,
    ),
  ].map(([, legend, body]) => [
    legend!,
    [...body!.matchAll(/<(?:input|select|textarea)[^>]* name="([^"]+)"/g)].map(
      ([, name]) => name!,
    ),
  ]);

/** The forms of the record whose list is at `list`: the add form, the Edit
 *  tab of one row, and the delete form of one row. */
export const recordForms = (list: string) => ({
  add: (app: App, fields: Fields): Promise<Page> =>
    app.submit(`${list}/new`, fields, list),
  remove: (app: App, id: number, confirmIdentifier: string): Promise<Page> =>
    app.submit(`${list}/${id}/delete`, { confirmIdentifier }),
  save: (app: App, id: number, fields: Fields): Promise<Page> =>
    app.submit(`${list}/${id}`, fields, `${list}/${id}/edit`),
});
