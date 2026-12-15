/** Admin servicing-event route shell. */

import {
  getServicingCosts,
  type ServicingCostRecord,
} from "#db/attendees/service-cost-legs.ts";
import {
  costBelongsToServicing,
  createServicingEvent,
  deleteServicingEvent,
  duplicateServicingEvent,
  editServiceCost,
  getAllServicingEvents,
  getServicingEvent,
  recordServiceCost,
  ServiceBookingChanged,
  type ServicingEvent,
  type ServicingEventInput,
  serviceBookingKey,
  servicingHoldsListing,
  updateServicingEvent,
} from "#db/attendees/servicing.ts";
import { getAllListings, listingNamesByIds } from "#db/listings/records.ts";
import { identity, map, mapById, unique } from "#fp";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  buildServicingFieldSchema,
  normalizeServicingForSave,
  parseServicingForm,
} from "#routes/admin/servicing/form-model.ts";
import {
  activeServicingListings,
  listingsForServicingEdit,
  renderServicingList,
  renderServicingPage,
  type ServicingPrefill,
} from "#routes/admin/servicing/page.tsx";
import { type AuthSession, withAuth } from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import { createEntityHandler, createIdEntityHandler } from "#routes/entity.ts";
import {
  adminRedirect,
  htmlResponse,
  notFoundResponse,
} from "#routes/response.ts";
import {
  authPageAt,
  formGuardAt,
  formPolicyAt,
  pageGuardAt,
} from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import {
  applyDemoOverrides,
  SERVICING_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import { validateForm } from "#shared/forms/validation.ts";
import { nowIso } from "#shared/now.ts";
import {
  selectedListingQuantities,
  selectedStartDate,
} from "#shared/order-select.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { parsePositiveMinorUnits } from "#shared/validation/money.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import type { ListingWithCount } from "#types";

const createPrefillFromRequest = (request: Request): ServicingPrefill => {
  const params = new URL(request.url).searchParams;
  return {
    quantities: selectedListingQuantities(params),
    startDate: selectedStartDate(params),
  };
};

const renderCreate = async (
  request: Request,
  session: AuthSession,
): Promise<string> =>
  renderServicingPage({
    event: null,
    listings: activeServicingListings(await getAllListings()),
    prefill: createPrefillFromRequest(request),
    session,
  });

const loadEditPage = async (
  id: number,
  session: AuthSession,
  retry?: ServicingEventInput,
): Promise<string | null> => {
  const event = await getServicingEvent(id);
  if (!event) return null;
  const [allListings, costs] = await Promise.all([
    getAllListings(),
    getServicingCosts(id),
  ]);
  const { deletedHolds, listings } = listingsForServicingEdit(
    allListings,
    event,
  );
  const costListingNames = await listingNamesByIds(
    unique(map((cost: ServicingCostRecord) => cost.listingId)(costs)),
  );
  return renderServicingPage({
    costListingNames,
    costs,
    deletedHolds,
    event,
    listings,
    retry,
    session,
  });
};

const handleServicingNewGet: TypedRouteHandler<"GET /admin/servicing/new"> =
  authPageAt("/admin/servicing/new")((session, request) =>
    renderCreate(request, session),
  );

const handleServicingListGet: TypedRouteHandler<"GET /admin/servicing"> =
  authPageAt("/admin/servicing")(async (session) => {
    const [listings, events] = await Promise.all([
      getAllListings(),
      getAllServicingEvents(await requireRequestPrivateKey()),
    ]);
    return renderServicingList(session, events, listings);
  });

const editPageResponse = async (
  id: number,
  session: AuthSession,
  proposed?: ServicingEventInput,
): Promise<Response> => {
  const page = await loadEditPage(id, session, proposed);
  return page ? htmlResponse(page, proposed ? 409 : 200) : notFoundResponse();
};

const handleServicingGet: TypedRouteHandler<"GET /admin/servicing/:id"> = (
  request,
  { id },
) =>
  pageGuardAt("/admin/servicing/:id")(request, (session) => {
    applyFlash(request);
    return editPageResponse(id, session);
  });

const parseCreateInput = async (form: FormParams) => {
  applyDemoOverrides(form, SERVICING_DEMO_FIELDS);
  // The rendered field schema bounds the submission (the day count's declared
  // minimum) before the attendee parser clamps a raw value into range.
  const checked = validateForm(form, buildServicingFieldSchema());
  if (!checked.valid) throw new Error(checked.error);
  const listings = await getAllListings();
  return normalizeServicingForSave(
    parseServicingForm(form, mapById(identity<ListingWithCount>)(listings)),
  );
};

const servicingErrorRedirect = (id: number, error: unknown): Response =>
  adminRedirect("servicingEdit", { id }, (error as Error).message, false);

const handleCostPost = async (
  id: number,
  form: FormParams,
  event: ServicingEvent,
): Promise<Response | null> => {
  if (!form.has("amount")) return null;
  const amount = parsePositiveMinorUnits(form.getString("amount"));
  const listingId = parsePositiveInt(form.getString("targetListingId"));
  if (amount === null || listingId === null) {
    return adminRedirect(
      "servicingEdit",
      { id },
      t("servicing.error.invalid_cost"),
      false,
    );
  }
  if (!(await servicingHoldsListing(id, listingId))) {
    return adminRedirect(
      "servicingEdit",
      { id },
      t("servicing.error.listing_not_held"),
      false,
    );
  }
  const serviceDate = event.bookings[0]?.date;
  const occurredAt = serviceDate ? `${serviceDate}T00:00:00.000Z` : nowIso();
  try {
    await recordServiceCost({
      amount,
      listingId,
      memo: form.getString("memo"),
      occurredAt,
      reference: form.getString("costIdempotencyKey") || undefined,
      servicingId: id,
    });
  } catch (err) {
    return servicingErrorRedirect(id, err);
  }
  return adminRedirect(
    "servicingEdit",
    { id },
    t("servicing.success.cost_recorded", { amount: form.getString("amount") }),
    true,
  );
};

const handleServicingNewPost: TypedRouteHandler<"POST /admin/servicing/new"> = (
  request,
) =>
  withAuth(
    request,
    formPolicyAt("/admin/servicing/new"),
    async (_session, form) => {
      try {
        const input = await parseCreateInput(form);
        const event = await createServicingEvent(input);
        return adminRedirect(
          "servicingEdit",
          { id: event.id },
          t("servicing.success.created", { name: event.name }),
          true,
        );
      } catch (err) {
        return adminRedirect("servicingNew", {}, (err as Error).message, false);
      }
    },
  );

const redirectServicingResult = async <T extends { id: number; name: string }>(
  id: number,
  action: () => Promise<T>,
  successMessage: (result: T) => string,
): Promise<Response> => {
  try {
    const result = await action();
    return adminRedirect(
      "servicingEdit",
      { id: result.id },
      successMessage(result),
      true,
    );
  } catch (err) {
    return servicingErrorRedirect(id, err);
  }
};

const servicingFormHandler = createIdEntityHandler<ServicingEvent>(
  getServicingEvent,
)(formGuardAt("/admin/servicing/:id"));

const handleServicingPost: TypedRouteHandler<"POST /admin/servicing/:id"> =
  servicingFormHandler(async (event, session, form, _request, { id }) => {
    const costResponse = await handleCostPost(id, form, event);
    if (costResponse) return costResponse;
    const expected =
      form.getString("originalBookings") || serviceBookingKey(event);
    const input = await parseCreateInput(form).catch((error: unknown) =>
      servicingErrorRedirect(id, error),
    );
    if (input instanceof Response) return input;
    const updated = await updateServicingEvent(id, input, expected).catch(
      (error: unknown) =>
        error instanceof ServiceBookingChanged
          ? editPageResponse(id, session, input)
          : servicingErrorRedirect(id, error),
    );
    if (updated instanceof Response) return updated;
    return adminRedirect(
      "servicingEdit",
      { id },
      t("servicing.success.updated", { name: updated.name }),
      true,
    );
  });

const handleServicingDeletePost: TypedRouteHandler<"POST /admin/servicing/:id/delete"> =
  servicingFormHandler(async (_event, _session, _form, _request, { id }) => {
    await deleteServicingEvent(id);
    return adminRedirect("home", {}, t("servicing.success.deleted"), true);
  });

const handleServicingDuplicatePost: TypedRouteHandler<"POST /admin/servicing/:id/duplicate"> =
  servicingFormHandler((_event, _session, _form, _request, { id }) =>
    redirectServicingResult(
      id,
      async () => duplicateServicingEvent(id),
      (copy) => t("servicing.success.duplicated", { name: copy.name }),
    ),
  );

const handleServicingCostPost: TypedRouteHandler<"POST /admin/servicing/:id/cost/:costId"> =
  createEntityHandler<{ costId: number; id: number }, ServicingEvent>(
    ({ id }) => getServicingEvent(id),
  )(formGuardAt("/admin/servicing/:id/cost/:costId"))(
    async (_event, _session, form, _request, { costId, id }) => {
      const amount = parsePositiveMinorUnits(form.getString("amount"));
      if (amount === null) {
        return adminRedirect(
          "servicingEdit",
          { id },
          t("servicing.error.invalid_cost_amount"),
          false,
        );
      }
      if (!(await costBelongsToServicing(costId, id))) {
        return notFoundResponse();
      }
      await editServiceCost(costId, { amount }, id);
      return adminRedirect(
        "servicingEdit",
        { id },
        t("servicing.success.cost_updated"),
        true,
      );
    },
  );

export const adminHandlers = defineAdminRoutes({
  "GET /admin/servicing": handleServicingListGet,
  "GET /admin/servicing/:id": handleServicingGet,
  "GET /admin/servicing/new": handleServicingNewGet,
  "POST /admin/servicing/:id": handleServicingPost,
  "POST /admin/servicing/:id/cost/:costId": handleServicingCostPost,
  "POST /admin/servicing/:id/delete": handleServicingDeletePost,
  "POST /admin/servicing/:id/duplicate": handleServicingDuplicatePost,
  "POST /admin/servicing/new": handleServicingNewPost,
});
