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
  demoOverrideValue,
  SERVICING_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import { DEMO_SERVICING_NAMES } from "#shared/demo/samples.ts";
import type { FormParams } from "#shared/form-data.ts";
import { nowIso } from "#shared/now.ts";
import { parseServicingForm, validateServicingDraft } from "./form-model.ts";

const listingTypesById = async () =>
  fieldById("listingType")(await getAllListings());

export const parseServiceInput = async (
  form: FormParams,
  event?: ServicingEvent,
) => {
  applyDemoOverrides(form, SERVICING_DEMO_FIELDS);
  return parseServicingForm(form, await listingTypesById(), event);
};

export const parseApiServiceInput = async (
  body: {
    readonly date: string | null;
    readonly days: number;
    readonly holds: readonly {
      readonly listing_id: number;
      readonly quantity: number;
    }[];
    readonly name: string;
  },
  revision: string,
  event?: ServicingEvent,
) =>
  validateServicingDraft(
    {
      dayCount: body.days,
      hasDate: true,
      holds: body.holds.map(({ listing_id: listingId, quantity }) => ({
        listingId,
        quantity,
      })),
      name: demoOverrideValue(body.name, DEMO_SERVICING_NAMES),
      revision,
      startDate: body.date ?? "",
    },
    await listingTypesById(),
    event,
  );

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
