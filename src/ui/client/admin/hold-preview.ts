// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import {
  formatHoldPreview,
  HOLD_DAILY_ATTR,
  HOLD_LISTING_ATTR,
  HOLD_PREVIEW_ATTR,
  HOLD_PREVIEW_KEYS,
  HOLD_RANGE_ATTR,
  type HoldPreviewCopy,
  type HoldPreviewField,
  holdPreviewDataAttr,
  MIXED_DAYS_ATTR,
  MIXED_START_ATTR,
} from "#features/servicing/hold-preview-state.ts";
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  forEachMatch,
  onFormEdit,
  requiredAttribute,
  requiredChild,
  setDomProps,
} from "#src/ui/client/dom.ts";

const quantityReader = (field: HTMLInputElement) => {
  const daily = field.hasAttribute(HOLD_DAILY_ATTR);
  const name = requiredAttribute(field, HOLD_LISTING_ATTR);
  const savedRange = field.getAttribute(HOLD_RANGE_ATTR);
  return (): HoldPreviewField => ({
    daily,
    name,
    rawQuantity: field.value,
    savedRange,
  });
};

const previewCopy = (output: HTMLOutputElement): HoldPreviewCopy =>
  // Every declared key has a required attribute. Object.fromEntries loses the keys.
  Object.fromEntries(
    HOLD_PREVIEW_KEYS.map((key) => [
      key,
      requiredAttribute(output, holdPreviewDataAttr(key)),
    ]),
  ) as HoldPreviewCopy;

const setupPreview = (output: HTMLOutputElement): void => {
  const form = requireValue(output.closest("form"), "Service event form");
  const start = requiredChild<HTMLInputElement>(
    form,
    `[name="${START_DATE_BOX}"]`,
  );
  const days = requiredChild<HTMLInputElement>(
    form,
    `[name="${DAY_COUNT_FIELD}"]`,
  );
  const quantities = Array.from(
    form.querySelectorAll<HTMLInputElement>(`[${HOLD_LISTING_ATTR}]`),
    quantityReader,
  );
  const copy = previewCopy(output);
  const mixed = output.hasAttribute(MIXED_START_ATTR)
    ? {
        dayCount: Number(requiredAttribute(output, MIXED_DAYS_ATTR)),
        hasMixedTimings: true,
        startDate: requiredAttribute(output, MIXED_START_ATTR),
      }
    : null;

  const update = () => {
    const next = formatHoldPreview(
      {
        badDateInput: start.validity.badInput,
        daysValid: days.validity.valid,
        daysValue: days.value,
        fields: quantities.map((read) => read()),
        mixed,
        startDate: start.value,
      },
      copy,
    );
    if (output.textContent === next) return;
    setDomProps(output, { textContent: next });
  };
  update();
  onFormEdit(form, update);
  // An incomplete date can change badInput without a change to the value.
  start.addEventListener("keyup", update);
  start.addEventListener("blur", update);
};

export const initHoldPreview = (): void =>
  forEachMatch(`[${HOLD_PREVIEW_ATTR}]`, setupPreview);
