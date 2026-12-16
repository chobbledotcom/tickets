// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  formatHoldPreview,
  HOLD_LISTING_ATTR,
  HOLD_LISTING_TYPE_DAILY,
  HOLD_PREVIEW_ATTR,
  HOLD_TYPE_ATTR,
  type HoldPreviewField,
  type HoldPreviewKey,
  holdPreviewDataAttr,
} from "#shared/servicing-hold-preview.ts";
import {
  forEachMatch,
  onFormEdit,
  requiredAttribute,
  requiredChild,
} from "#src/ui/client/dom.ts";

const readField = (field: HTMLInputElement): HoldPreviewField => ({
  daily: field.getAttribute(HOLD_TYPE_ATTR) === HOLD_LISTING_TYPE_DAILY,
  name: requiredAttribute(field, HOLD_LISTING_ATTR),
  rawQuantity: field.value,
});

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
  const fields = [
    ...form.querySelectorAll<HTMLInputElement>(`[${HOLD_TYPE_ATTR}]`),
  ];
  const text = (key: HoldPreviewKey) =>
    requiredAttribute(output, holdPreviewDataAttr(key));

  const update = () => {
    const next = formatHoldPreview(
      {
        daysValid: days.validity.valid,
        daysValue: days.value,
        fields: fields.map(readField),
        startDate: start.value,
      },
      text,
    );
    if (output.textContent === next) return;
    // single-assignment-ignore: Announce the current draft once.
    output.textContent = next;
  };
  update();
  onFormEdit(form, update);
};

export const initHoldPreview = (): void =>
  forEachMatch(`[${HOLD_PREVIEW_ATTR}]`, setupPreview);
