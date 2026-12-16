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
  HOLD_PREVIEW_KEYS,
  HOLD_TYPE_ATTR,
  type HoldPreviewCopy,
  type HoldPreviewField,
  holdPreviewDataAttr,
} from "#shared/servicing-hold-preview.ts";
import {
  forEachMatch,
  onFormEdit,
  requiredAttribute,
  requiredChild,
} from "#src/ui/client/dom.ts";

const quantityReader = (field: HTMLInputElement) => {
  const daily = field.getAttribute(HOLD_TYPE_ATTR) === HOLD_LISTING_TYPE_DAILY;
  const name = requiredAttribute(field, HOLD_LISTING_ATTR);
  return (): HoldPreviewField => ({ daily, name, rawQuantity: field.value });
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
    form.querySelectorAll<HTMLInputElement>(`[${HOLD_TYPE_ATTR}]`),
    quantityReader,
  );
  const copy = previewCopy(output);

  const update = () => {
    const next = formatHoldPreview(
      {
        badDateInput: start.validity.badInput,
        daysValid: days.validity.valid,
        daysValue: days.value,
        fields: quantities.map((read) => read()),
        startDate: start.value,
      },
      copy,
    );
    if (output.textContent === next) return;
    // single-assignment-ignore: Announce the current draft once.
    output.textContent = next;
  };
  update();
  onFormEdit(form, update);
  // An incomplete date can change badInput without a change to the value.
  start.addEventListener("keyup", update);
  start.addEventListener("blur", update);
};

export const initHoldPreview = (): void =>
  forEachMatch(`[${HOLD_PREVIEW_ATTR}]`, setupPreview);
