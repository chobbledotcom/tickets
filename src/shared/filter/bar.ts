// effects: pure
/**
 * The "header actions" row that sits above a table: a labelled bar of filter
 * links. It shows, for example, "Showing: All / Standard / Daily" or "Agent:
 * All / None / Van 1". The active option is bold and underlined. The rest are
 * links. Shared by the listing-type and logistics-agent filters so both render
 * identical markup.
 */

import { escapeHtml } from "#jsx/escape-html.ts";

/** One option in a filter bar. */
export type FilterBarOption = {
  /** Whether this is the active option (bold + underlined rather than a link). */
  active: boolean;
  /** Plain text, including names that an operator supplies. */
  label: string;
  /** Target href for the inactive link. */
  href: string;
};

const renderOption = (option: FilterBarOption): string => {
  const text = escapeHtml(option.label);
  return option.active
    ? `<strong><u>${text}</u></strong>`
    : `<a href="${escapeHtml(option.href)}">${text}</a>`;
};

/**
 * Render a labelled filter bar as the `.table-actions` div shown above a
 * table. A null label renders the bare links, for a bar whose options already
 * name themselves (for example, "All / Checked In / Checked Out").
 */
export const renderFilterBar = (
  label: string | null,
  options: readonly FilterBarOption[],
): string => {
  const heading = label === null ? "" : `${escapeHtml(label)}: `;
  const links = options.map(renderOption).join(" / ");
  return `<div class="table-actions">${heading}${links}</div>`;
};
