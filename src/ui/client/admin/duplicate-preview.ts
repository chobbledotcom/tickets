// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Duplicate-group preview: re-renders the preview table live as the admin
 * types into the form. Uses the same buildDuplicatePreview helper that the
 * server uses when actually performing the duplication, so the preview is
 * guaranteed to match the result.
 */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import { escapeHtml } from "#jsx/escape-html.ts";
import {
  buildDuplicatePreview,
  formatIsoForPreview,
  REPLACEMENT_FIELDS,
} from "#shared/bulk-replace.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { requiredChild } from "#src/ui/client/dom.ts";

/* jscpd:ignore-start -- static data, not code */
const PreviewableListingsSchema = v.array(
  v.object({
    date: v.string(),
    id: v.number(),
    name: v.string(),
  }),
);
/* jscpd:ignore-end */

export const initDuplicatePreview = (): void => {
  const container = document.querySelector<HTMLElement>(
    "[data-duplicate-preview]",
  );
  const dataEl = document.getElementById("duplicate-preview-listings");
  const tbody = document.querySelector<HTMLTableSectionElement>(
    "[data-duplicate-preview-rows]",
  );
  if (!container || !dataEl || !tbody) return;

  const listings = parseOrNull(
    PreviewableListingsSchema,
    parseJsonOrNull(dataEl.textContent ?? "[]"),
  );
  if (listings === null) return;
  const tz = container.dataset.timezone ?? "UTC";
  const controls = mapValues(REPLACEMENT_FIELDS, (_field, name) =>
    requiredChild<HTMLInputElement>(
      container,
      `[data-duplicate-field="${name}"]`,
    ),
  );

  const renderPreview = () => {
    const replacements = mapValues(controls, (input) => input.value);
    const rows = buildDuplicatePreview(listings, replacements);
    tbody.innerHTML = rows
      .map((row) => {
        const td = (cls: string, text: string) =>
          `<td data-preview-${cls}>${escapeHtml(text)}</td>`;
        return (
          `<tr data-listing-id="${row.id}">` +
          td("original-name", row.originalName) +
          td("new-name", row.newName) +
          td("original-date", formatIsoForPreview(row.originalDate, tz)) +
          td("new-date", formatIsoForPreview(row.newDate, tz)) +
          "</tr>"
        );
      })
      .join("");
  };

  for (const input of Object.values(controls)) {
    input.addEventListener("input", renderPreview);
  }
};
