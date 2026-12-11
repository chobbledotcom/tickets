/** The package and member that own a picture on the served page. */

import { pageRoot } from "#test-utils/test-browser/page.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";
import type { Group } from "#types";

/** The parsed tree repairs an omitted end tag. Check this one fact in the source. */
const assertSectionClosed = (html: string, group: Group): void => {
  const marker = new RegExp(
    `\\sdata-package-section\\s*=\\s*(?:"${group.id}"|'${group.id}'|${group.id}(?=[\\s>]))`,
    "i",
  );
  let depth = 0;
  for (const [tag, close] of html.matchAll(
    /<(\/?)fieldset\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi,
  )) {
    if (depth === 0 && !marker.test(tag)) continue;
    depth += close ? -1 : 1;
    if (depth === 0) return;
  }
  throw new Error(`the page leaves the package ${group.name}'s section open`);
};

export const packageSection = (
  page: { readonly html: string },
  group: Group,
): Element => {
  const section = pageRoot(page).querySelector(
    `fieldset[data-package-section="${group.id}"]`,
  );
  if (!section)
    throw new Error(`the page shows no section for the package ${group.name}`);
  assertSectionClosed(page.html, group);
  return section;
};

export const memberRow = (section: Element, memberName: string): Element => {
  const quantity = Array.from(
    section.querySelectorAll("label > .package-member-qty"),
  ).find(
    (qty) =>
      qty.closest("fieldset[data-package-section]") === section &&
      pageText(qty.parentElement!) === `${memberName} ${pageText(qty)}`,
  );
  if (!quantity)
    throw new Error(`the package section shows no row for ${memberName}`);
  const row = quantity.closest(".ticket-row");
  if (!row || !section.contains(row)) {
    throw new Error(`the package section renders ${memberName} outside a row`);
  }
  return row;
};
