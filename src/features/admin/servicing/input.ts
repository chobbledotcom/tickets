import type { RecordServiceCostInput } from "#db/attendees/service-cost-rules.ts";
import {
  recordServiceCost,
  type ServicingEvent,
} from "#db/attendees/servicing.ts";
import { ServicingInputError } from "#db/attendees/servicing-errors.ts";
import { getAllListings } from "#db/listings/records.ts";
import { identity, mapById } from "#fp";
import { normalizeDatetime } from "#shared/dates.ts";
import {
  applyDemoOverrides,
  SERVICING_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import { validateForm } from "#shared/forms/validation.ts";
import { nowIso } from "#shared/now.ts";
import { START_DATE_BOX } from "#shared/order-select.ts";
import type { ListingWithCount } from "#types";
import { listingsForServicingEdit } from "./draft.ts";
import {
  buildServicingFieldSchema,
  normalizeServicingForSave,
  parseServicingForm,
} from "./form-model.ts";

export const parseServiceInput = async (
  form: FormParams,
  event?: ServicingEvent,
) => {
  applyDemoOverrides(form, SERVICING_DEMO_FIELDS);
  // Reject out-of-range days before the attendee parser clamps them.
  const checked = validateForm(form, buildServicingFieldSchema());
  if (!checked.valid) throw new ServicingInputError(checked.error);
  const { listings } = listingsForServicingEdit(await getAllListings(), event);
  const byId = mapById(identity<ListingWithCount>)(listings);
  return normalizeServicingForSave(
    parseServicingForm(form, byId, event),
    form.has(START_DATE_BOX),
    event,
  );
};

export const recordEventCost = (
  event: ServicingEvent,
  input: Pick<
    RecordServiceCostInput,
    "amount" | "listingId" | "memo" | "reference"
  >,
) =>
  recordServiceCost({
    ...input,
    occurredAt: event.date
      ? normalizeDatetime(event.date, "service date")
      : nowIso(),
    servicingId: event.id,
  });
