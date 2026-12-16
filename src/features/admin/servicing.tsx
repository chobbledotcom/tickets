/** Admin servicing-event route shell. */

import {
  getServicingCosts,
  type ServicingCostRecord,
} from "#db/attendees/service-cost-legs.ts";
import type { CostEditResult } from "#db/attendees/service-cost-store.ts";
import {
  createServicingEvent,
  deleteServicingEvent,
  duplicateServicingEvent,
  editServiceCost,
  getAllServicingEvents,
  getServicingEvent,
  recordServiceCost,
  reverseServiceCost,
  type ServicingEvent,
  updateServicingEvent,
} from "#db/attendees/servicing.ts";
import {
  isServiceCostRefusal,
  ListingNotHeldError,
  StaleServicingEditError,
} from "#db/attendees/servicing-rules.ts";
import { getAllListings, listingNamesByIds } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  identity,
  mapById,
  mapNotNullish,
  requiredMapValue,
  unique,
} from "#fp";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  formatCurrentHoldsSummary,
  SERVICING_COST_FORM_ID,
  SERVICING_REVISION_FIELD,
  type ServicingPrefill,
  servicingCostRowId,
} from "#routes/admin/servicing/draft.ts";
import {
  buildServicingFieldSchema,
  normalizeServicingForSave,
  parseCostTarget,
  parseServicingForm,
} from "#routes/admin/servicing/form-model.ts";
import {
  activeServicingListings,
  listingsForServicingEdit,
  renderServicingList,
  renderServicingPage,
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
import { formatCurrency } from "#shared/currency.ts";
import { datetimeDayLabel } from "#shared/date-labels.ts";
import { normalizeDatetime } from "#shared/dates.ts";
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
import { utcToLocalInput } from "#shared/timezone.ts";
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
    unique(mapNotNullish((cost: ServicingCostRecord) => cost.listingId)(costs)),
  );
  return renderServicingPage({
    costListingNames,
    costs,
    deletedHolds,
    event,
    listings,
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

const handleServicingGet: TypedRouteHandler<"GET /admin/servicing/:id"> = (
  request,
  { id },
) =>
  pageGuardAt("/admin/servicing/:id")(request, async (session) => {
    applyFlash(request);
    const page = await loadEditPage(id, session);
    return page ? htmlResponse(page) : notFoundResponse();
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

const servicingErrorRedirect = (
  id: number,
  error: unknown,
  formId?: string,
): Response =>
  adminRedirect(
    "servicingEdit",
    { id },
    (error as Error).message,
    false,
    formId ? { formId } : undefined,
  );

const costDestinationName = async (
  listingId: number | null,
): Promise<string> =>
  listingId === null
    ? t("servicing.other_business_cost")
    : requiredMapValue(await listingNamesByIds([listingId]), listingId);

const handleCostPost = async (
  id: number,
  form: FormParams,
  event: ServicingEvent,
): Promise<Response | null> => {
  if (!form.has("amount")) return null;
  const amount = parsePositiveMinorUnits(form.getString("amount"));
  const target = parseCostTarget(form.getString("targetListingId"));
  if (amount === null || target === null) {
    return adminRedirect(
      "servicingEdit",
      { id },
      t("servicing.error.invalid_cost"),
      false,
      { formId: SERVICING_COST_FORM_ID },
    );
  }
  const listingId = target.kind === "listing" ? target.listingId : null;
  const occurredAt = event.date
    ? normalizeDatetime(event.date, "service date")
    : nowIso();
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
    if (!isServiceCostRefusal(err)) throw err;
    return err instanceof ListingNotHeldError
      ? adminRedirect(
          "servicingEdit",
          { id },
          t("servicing.error.listing_not_held"),
          false,
          { formId: SERVICING_COST_FORM_ID },
        )
      : servicingErrorRedirect(id, err, SERVICING_COST_FORM_ID);
  }
  const destination = await costDestinationName(listingId);
  const date = datetimeDayLabel(
    utcToLocalInput(occurredAt, settingsRead.timezone),
  );
  return adminRedirect(
    "servicingEdit",
    { id },
    t("servicing.success.cost_recorded", {
      amount: formatCurrency(amount),
      date,
      destination,
    }),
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

const staleEventRedirect = async (
  id: number,
  current: ServicingEvent,
): Promise<Response> => {
  const names = await listingNamesByIds(
    current.bookings.map((booking) => booking.listingId),
  );
  return adminRedirect(
    "servicingEdit",
    { id },
    t("servicing.error.event_changed", {
      holds: formatCurrentHoldsSummary(current, names),
    }),
    false,
  );
};

const handleServicingPost: TypedRouteHandler<"POST /admin/servicing/:id"> =
  servicingFormHandler(async (event, _session, form, _request, { id }) => {
    const costResponse = await handleCostPost(id, form, event);
    if (costResponse) return costResponse;
    try {
      const input = await parseCreateInput(form);
      const updated = await updateServicingEvent(
        id,
        input,
        form.getString(SERVICING_REVISION_FIELD),
      );
      return adminRedirect(
        "servicingEdit",
        { id: updated.id },
        t("servicing.success.updated", { name: updated.name }),
        true,
      );
    } catch (err) {
      if (err instanceof StaleServicingEditError) {
        return staleEventRedirect(id, err.current);
      }
      return servicingErrorRedirect(id, err);
    }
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

const costMutationRedirect = (
  id: number,
  costId: number,
  result: CostEditResult,
  successMessage: string,
): Promise<Response> | Response => {
  const rowAnchor = { formId: servicingCostRowId(costId) };
  if (result.kind === "not_found") return notFoundResponse();
  if (result.kind === "reversed") {
    return adminRedirect(
      "servicingEdit",
      { id },
      t("servicing.error.cost_reversed"),
      false,
      rowAnchor,
    );
  }
  if (result.kind === "stale") {
    const current = formatCurrency(result.amount);
    return adminRedirect(
      "servicingEdit",
      { id },
      t("servicing.error.cost_changed", { current }),
      false,
      rowAnchor,
    );
  }
  return adminRedirect(
    "servicingEdit",
    { id },
    successMessage,
    true,
    rowAnchor,
  );
};

const servicingCostEntity = createEntityHandler<
  { costId: number; id: number },
  ServicingEvent
>(({ id }) => getServicingEvent(id));

const costRowMutation = (
  path:
    | "/admin/servicing/:id/cost/:costId"
    | "/admin/servicing/:id/cost/:costId/reverse",
  run: (
    costId: number,
    revision: number | null,
    id: number,
    form: FormParams,
  ) => Promise<CostEditResult> | Response,
  successKey:
    | "servicing.success.cost_updated"
    | "servicing.success.cost_reversed",
) =>
  servicingCostEntity(formGuardAt(path))(
    async (_event, _session, form, _request, { costId, id }) => {
      const revision = parsePositiveInt(form.getString("costRevision"));
      const result = await run(costId, revision, id, form);
      return result instanceof Response
        ? result
        : costMutationRedirect(id, costId, result, t(successKey));
    },
  );

const handleServicingCostPost: TypedRouteHandler<"POST /admin/servicing/:id/cost/:costId"> =
  costRowMutation(
    "/admin/servicing/:id/cost/:costId",
    (costId, revision, id, form) => {
      const amount = parsePositiveMinorUnits(form.getString("amount"));
      if (amount === null) {
        return adminRedirect(
          "servicingEdit",
          { id },
          t("servicing.error.invalid_cost_amount"),
          false,
          { formId: servicingCostRowId(costId) },
        );
      }
      return editServiceCost(costId, { amount, revision }, id);
    },
    "servicing.success.cost_updated",
  );

const handleServicingCostReversePost: TypedRouteHandler<"POST /admin/servicing/:id/cost/:costId/reverse"> =
  costRowMutation(
    "/admin/servicing/:id/cost/:costId/reverse",
    (costId, revision, id) => reverseServiceCost(costId, revision, id),
    "servicing.success.cost_reversed",
  );

export const adminHandlers = defineAdminRoutes({
  "GET /admin/servicing": handleServicingListGet,
  "GET /admin/servicing/:id": handleServicingGet,
  "GET /admin/servicing/new": handleServicingNewGet,
  "POST /admin/servicing/:id": handleServicingPost,
  "POST /admin/servicing/:id/cost/:costId": handleServicingCostPost,
  "POST /admin/servicing/:id/cost/:costId/reverse":
    handleServicingCostReversePost,
  "POST /admin/servicing/:id/delete": handleServicingDeletePost,
  "POST /admin/servicing/:id/duplicate": handleServicingDuplicatePost,
  "POST /admin/servicing/new": handleServicingNewPost,
});
