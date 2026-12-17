import type { RecordServiceCostInput } from "#db/attendees/service-cost-rules.ts";
import {
  recordServiceCost,
  type ServicingEvent,
} from "#db/attendees/servicing.ts";
import { getAllListings } from "#db/listings/records.ts";
import { fieldById } from "#fp";
import { normalizeDatetime } from "#shared/dates.ts";
import {
  applyDemoOverrides,
  SERVICING_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import { nowIso } from "#shared/now.ts";
import { listingsForServicingEdit } from "./draft.ts";
import { parseServicingForm } from "./form-model.ts";

export const parseServiceInput = async (
  form: FormParams,
  event?: ServicingEvent,
) => {
  applyDemoOverrides(form, SERVICING_DEMO_FIELDS);
  const { listings } = listingsForServicingEdit(await getAllListings(), event);
  return parseServicingForm(form, fieldById("listingType")(listings), event);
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
