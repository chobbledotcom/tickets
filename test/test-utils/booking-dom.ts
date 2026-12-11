import { requireElement } from "#test-utils/happy-dom.ts";

export const namedControl = (
  name: string,
): HTMLInputElement | HTMLSelectElement =>
  requireElement(document, `input[name="${name}"], select[name="${name}"]`);

const selectHtml = (
  name: string,
  value: string,
  choices: string[],
  attributes = "",
): string => {
  const options = Array.from(
    new Set([value, ...choices]),
    (choice) => `<option value="${choice}">${choice}</option>`,
  );
  return `<select name="${name}"${attributes}>${options.join("")}</select>`;
};

const quantities = ["0", "1", "2", "3"];

export const quantityHtml = (id: string, value: string): string =>
  selectHtml(`quantity${id}`, value, quantities);

export const hiddenQuantityHtml = (id: string, value = "1"): string =>
  `<input type="hidden" name="quantity${id}" value="${value}">`;

export const packageSelectorHtml = (
  members: string[],
  value: string,
  groupId = "3",
): string =>
  selectHtml(
    `packageQuantity${groupId}`,
    value,
    quantities,
    ` data-package-members="${members.join(" ")}"`,
  );

export const childSelectorHtml = (parentId: string, content = ""): string =>
  `<fieldset class="child-selector" data-parent-id="${parentId}">${content}</fieldset>`;

export type ChildCompat = {
  dates?: string[] | Record<string, string[]>;
  spans?: number[];
};

const compatAttributes = ({ dates, spans }: ChildCompat): string => {
  const bySpan = Array.isArray(dates) ? { "1": dates } : dates;
  const days =
    bySpan &&
    Object.entries(bySpan)
      .map(([span, starts]) => `${span}:${starts.join(",")}`)
      .join("|");
  return (
    (days === undefined ? "" : ` data-child-dates="${days}"`) +
    (spans === undefined ? "" : ` data-child-spans="${spans.join(",")}"`)
  );
};

export const childQtyHtml = (
  parentId: string,
  childId: string,
  value = "0",
  disabled = false,
  compat?: ChildCompat,
): string => {
  // Sold-out children have no data-child-qty marker.
  const managed = compat
    ? ` data-child-qty="${childId}"${compatAttributes(compat)}`
    : "";
  return selectHtml(
    `childQty${parentId}_${childId}`,
    value,
    quantities,
    (disabled ? " disabled" : "") + managed,
  );
};

export const soleChildHtml = (
  parentId: string,
  childId: string,
  compat: ChildCompat = {},
): string =>
  `<p class="child-option child-sole" data-sole-parent="${parentId}" data-sole-child="${childId}"${compatAttributes(compat)}></p>`;

export const dateHtml = (value = "", otherDates: string[] = []): string =>
  selectHtml("date", value, otherDates);

export const dayCountHtml = (value = ""): string =>
  selectHtml("dayCount", value, ["", "1", "2", "3"]);

export const childHintHtml = (parentId: string): string =>
  `<span data-child-hint="${parentId}"></span>`;

export const childPriceHtml = (parentId: string, childId: string): string =>
  `<input type="text" name="childPrice${parentId}_${childId}">`;
