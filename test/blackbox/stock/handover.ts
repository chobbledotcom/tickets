import { requireValue } from "#shared/required-value.ts";
import type { App } from "#test/blackbox/driver.ts";
import {
  reserveForm,
  stockAction,
  stockBooking,
} from "#test/blackbox/stock/reservations.ts";
import { optionsOffered } from "#test/specs/support/form-controls/reading.ts";
import { selectedEntries } from "#test-utils/test-browser/pressing.ts";
export const directCheckout = async (
  app: App,
  id: number,
  sku: string,
  quantity: number,
  includeKit = false,
) => {
  const { path, fields } = await reserveForm(app, id, sku, "", "Check out now");
  return app.postRaw(path, {
    ...fields,
    ...(includeKit ? { includeKit: "1" } : {}),
    quantity: String(quantity),
  });
};

export const handoverForm = async (
  app: App,
  id: number,
  sku: string,
  locationId?: number | "batch",
  label = "",
) => {
  const { base, section } = await stockBooking(app, id, label);
  const form = stockAction(section, sku, locationId ? "Return" : "Check out");
  const fields = Object.fromEntries(selectedEntries(form));
  if (!locationId || locationId === "batch" || fields.destination)
    return { fields, path: base };
  const destination = requireValue(
    optionsOffered(form.form, "destination").find((value) =>
      value.startsWith(`[${locationId},`),
    ),
    "Missing return bin",
  );
  return { fields: { ...fields, destination }, path: base };
};

const submit = async (...args: Parameters<typeof handoverForm>) => {
  const { fields, path } = await handoverForm(...args);
  return args[0].postRaw(path, fields);
};

export const checkOut = (app: App, id: number, sku: string, label = "") =>
  submit(app, id, sku, undefined, label);

export const returnUnit = (
  app: App,
  id: number,
  sku: string,
  bin: number | "batch",
  label = "",
) => submit(app, id, sku, bin, label);
