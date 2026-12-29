// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import {
  buildDuplicatePreview,
  formatIsoForPreview,
  REPLACEMENT_FIELDS,
} from "#shared/bulk-replace.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { itemAt } from "#shared/required-value.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { requiredChild, setDomProps } from "#src/ui/client/dom.ts";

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
    requiredChild<HTMLInputElement>(container, `input[name="${name}"]`),
  );
  const cells = Array.from(tbody.querySelectorAll("tr"), (row) => ({
    date: requiredChild(row, "[data-preview-new-date]"),
    name: requiredChild(row, "[data-preview-new-name]"),
  }));

  const renderPreview = () => {
    const replacements = mapValues(controls, (input) => input.value);
    const rows = buildDuplicatePreview(listings, replacements);
    for (const [index, row] of rows.entries()) {
      const cell = itemAt(cells, index, "Missing preview row");
      setDomProps(cell.name, { textContent: row.newName });
      setDomProps(cell.date, {
        textContent: formatIsoForPreview(row.newDate, tz),
      });
    }
  };

  for (const input of Object.values(controls)) {
    input.addEventListener("input", renderPreview);
  }
};
