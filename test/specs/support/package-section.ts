/** The package and member that own a picture on the served page. */

import { assert } from "@std/assert";
import { requireValue } from "#shared/required-value.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";
import type { Group } from "#types";

/** The parsed tree repairs an omitted end tag. Check this one fact in the source. */
const assertSectionClosed = (html: string, group: Group): void => {
  const marker = new RegExp(
    `\\sdata-package-section\\s*=\\s*(?:"${group.id}"|'${group.id}'|${group.id}(?=[\\s>]))`,
    "i",
  );
  const tags = [
    ...html.matchAll(/<(\/?)fieldset\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi),
  ];
  const openAt = tags.findIndex(([tag]) => marker.test(tag));
  assert(openAt >= 0, `the page shows no open tag for package ${group.name}`);
  let depth = 0;
  const closed = tags.slice(openAt).some(([, close]) => {
    depth += close ? -1 : 1;
    return depth === 0;
  });
  assert(closed, `the page leaves the package ${group.name}'s section open`);
};

export const packageSection = (
  page: { readonly html: string },
  group: Group,
): Element => {
  const section = requireValue(
    pageRoot(page).querySelector(
      `fieldset[data-package-section="${group.id}"]`,
    ),
    `the page shows no section for the package ${group.name}`,
  );
  assertSectionClosed(page.html, group);
  return section;
};

export const memberRow = (section: Element, memberName: string): Element => {
  const quantity = requireValue(
    Array.from(section.querySelectorAll("label > .package-member-qty")).find(
      (qty) =>
        qty.closest("fieldset[data-package-section]") === section &&
        pageText(qty.parentElement!) === `${memberName} ${pageText(qty)}`,
    ),
    `the package section shows no row for ${memberName}`,
  );
  const row = requireValue(
    quantity.closest(".ticket-row"),
    `the package section renders ${memberName} outside a row`,
  );
  assert(
    section.contains(row),
    `the package section renders ${memberName} outside a row`,
  );
  return row;
};
