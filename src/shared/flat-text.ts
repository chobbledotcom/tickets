// effects: pure
/**
 * Admin text on one line. A question text or an attribute name can hold line
 * breaks. Each line break becomes " / ", so the text fits in a table cell, a
 * heading, or a confirmation prompt. The raw markdown stays as it is, so an
 * operator sees what they typed. The JSX or attribute context that shows the
 * result does the HTML escape.
 */

export const flatText = (text: string): string => text.replace(/\r?\n/g, " / ");

/** Read one string field from a row and flatten its line breaks. */
export const flatField =
  <K extends string>(key: K) =>
  (row: Record<K, string>): string =>
    flatText(row[key]);
