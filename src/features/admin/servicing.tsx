/** Admin servicing-event route shell. */

import {
  getServicingCosts,
  type ServicingCostRecord,
} from "#db/attendees/service-cost-legs.ts";
import {
  type CostEditResult,
  isServiceCostRefusal,
} from "#db/attendees/service-cost-rules.ts";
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
  ServicingInputError,
  ServicingNotFoundError,
} from "#db/attendees/servicing-errors.ts";
import { StaleServicingEditError } from "#db/attendees/servicing-rules.ts";
import { getAllListings, listingNamesByIds } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import { identity, mapById, mapNotNullish, unique } from "#fp";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  costEditFeedback,
  costRefusalMessage,
  draftFormKind,
  formatCostConfirmation,
  SERVICING_FIELDS,
  SERVICING_FORM_KINDS,
  SERVICING_REFUSED_STATUS,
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
import { normalizeDatetime } from "#shared/dates.ts";
import {
  applyDemoOverrides,
  SERVICING_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import { setFlashContext } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { validateForm } from "#shared/forms/validation.ts";
import { nowIso } from "#shared/now.ts";
import {
  START_DATE_BOX,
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

const renderEdit = async (
  event: ServicingEvent,
  session: AuthSession,
  guardConflict = false,
): Promise<string> => {
  const [allListings, costs] = await Promise.all([
    getAllListings(),
    getServicingCosts(event.id),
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
    guardConflict,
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
    const event = await getServicingEvent(id);
    return event
      ? htmlResponse(await renderEdit(event, session))
      : notFoundResponse();
  });

const parseServiceInput = async (form: FormParams, event?: ServicingEvent) => {
  applyDemoOverrides(form, SERVICING_DEMO_FIELDS);
  // The rendered field schema bounds the submission (the day count's declared
  // minimum) before the attendee parser clamps a raw value into range.
  const checked = validateForm(form, buildServicingFieldSchema());
  if (!checked.valid) throw new ServicingInputError(checked.error);
  const listings = await getAllListings();
  return normalizeServicingForSave(
    parseServicingForm(
      form,
      mapById(identity<ListingWithCount>)(listings),
      event,
    ),
    form.has(START_DATE_BOX),
  );
};

/** Render the captured form in this request. A redirect can reach another isolate. */
const refusedEdit = async (
  event: ServicingEvent,
  session: AuthSession,
  error: string,
  status: number = SERVICING_REFUSED_STATUS.invalid,
): Promise<Response> => {
  setFlashContext({ error });
  const conflict = status === SERVICING_REFUSED_STATUS.conflict;
  return htmlResponse(await renderEdit(event, session, conflict), status);
};

const costDestinationName = async (
  listingId: number | null,
): Promise<string> =>
  listingId === null
    ? t("servicing.other_business_cost")
    : ((await listingNamesByIds([listingId])).get(listingId) ??
      t("servicing.deleted_listing"));

const handleCostPost = async (
  event: ServicingEvent,
  session: AuthSession,
  form: FormParams,
): Promise<Response> => {
  const amount = parsePositiveMinorUnits(
    form.getString(SERVICING_FIELDS.amount),
  );
  const target = parseCostTarget(
    form.getString(SERVICING_FIELDS.targetListingId),
  );
  if (amount === null || target === null) {
    return refusedEdit(event, session, t("servicing.error.invalid_cost"));
  }
  const listingId = target.kind === "listing" ? target.listingId : null;
  const receipt = await recordServiceCost({
    amount,
    listingId,
    memo: form.getString(SERVICING_FIELDS.memo),
    occurredAt: event.date
      ? normalizeDatetime(event.date, "service date")
      : nowIso(),
    reference: form.has(SERVICING_FIELDS.costIdempotencyKey)
      ? form.getString(SERVICING_FIELDS.costIdempotencyKey)
      : undefined,
    servicingId: event.id,
  }).catch((error: unknown) => {
    if (!isServiceCostRefusal(error)) throw error;
    return error;
  });
  if (receipt instanceof Error) {
    return refusedEdit(event, session, costRefusalMessage(receipt));
  }
  const destination = await costDestinationName(listingId);
  return adminRedirect(
    "servicingEdit",
    { id: event.id },
    formatCostConfirmation(receipt, destination, settingsRead),
    true,
    { formId: servicingCostRowId(receipt.id) },
  );
};

const savedEvent = (
  event: ServicingEvent,
  message:
    | "servicing.success.created"
    | "servicing.success.updated"
    | "servicing.success.duplicated",
) =>
  adminRedirect(
    "servicingEdit",
    { id: event.id },
    t(message, { name: event.name }),
    true,
  );

const missingEventToNotFound = (error: unknown): Promise<Response> => {
  if (error instanceof ServicingNotFoundError) return notFoundResponse();
  throw error;
};

const eventRefusal = (
  error: unknown,
  refused: (message: string) => Response | Promise<Response>,
) =>
  error instanceof ServicingInputError
    ? refused(error.message)
    : missingEventToNotFound(error);

const handleServicingNewPost: TypedRouteHandler<"POST /admin/servicing/new"> = (
  request,
) =>
  withAuth(
    request,
    formPolicyAt("/admin/servicing/new"),
    async (session, form) => {
      try {
        const input = await parseServiceInput(form);
        const event = await createServicingEvent(input);
        return savedEvent(event, "servicing.success.created");
      } catch (err) {
        if (!(err instanceof ServicingInputError)) throw err;
        setFlashContext({ error: err.message });
        return htmlResponse(
          await renderCreate(request, session),
          SERVICING_REFUSED_STATUS.invalid,
        );
      }
    },
  );

const servicingFormHandler = createIdEntityHandler<ServicingEvent>(
  getServicingEvent,
)(formGuardAt("/admin/servicing/:id"));

const handleServicingPost: TypedRouteHandler<"POST /admin/servicing/:id"> =
  servicingFormHandler(async (event, session, form, _request, { id }) => {
    const kind = draftFormKind(form);
    if (kind === SERVICING_FORM_KINDS.cost) {
      return handleCostPost(event, session, form).catch(missingEventToNotFound);
    }
    if (kind === SERVICING_FORM_KINDS.correction) {
      return refusedEdit(event, session, t("servicing.error.invalid_cost"));
    }
    try {
      const input = await parseServiceInput(form, event);
      const updated = await updateServicingEvent(
        id,
        input,
        form.getString(SERVICING_REVISION_FIELD),
      );
      return savedEvent(updated, "servicing.success.updated");
    } catch (err) {
      if (err instanceof StaleServicingEditError) {
        return refusedEdit(
          err.current,
          session,
          t("servicing.error.event_changed"),
          SERVICING_REFUSED_STATUS.conflict,
        );
      }
      return eventRefusal(err, (message) =>
        refusedEdit(event, session, message),
      );
    }
  });

const servicingAction = (run: (id: number) => Promise<Response>) =>
  servicingFormHandler((event) => run(event.id));

const handleServicingDeletePost = servicingAction(async (id) => {
  try {
    await deleteServicingEvent(id);
    return adminRedirect("home", {}, t("servicing.success.deleted"), true);
  } catch (err) {
    return missingEventToNotFound(err);
  }
});

const handleServicingDuplicatePost = servicingAction(async (id) => {
  try {
    const copy = await duplicateServicingEvent(id);
    return savedEvent(copy, "servicing.success.duplicated");
  } catch (err) {
    return eventRefusal(err, (message) =>
      adminRedirect("servicingEdit", { id }, message, false),
    );
  }
});

const costMutationRedirect = (
  id: number,
  costId: number,
  result: CostEditResult,
  successMessage: string,
): Promise<Response> | Response => {
  const feedback = costEditFeedback(
    result,
    successMessage,
    settingsRead.currency,
  );
  if (feedback === null) return notFoundResponse();
  return adminRedirect(
    "servicingEdit",
    { id },
    feedback.message,
    feedback.succeeded,
    { formId: servicingCostRowId(costId) },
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
      const revision = parsePositiveInt(
        form.getString(SERVICING_FIELDS.costRevision),
      );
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
      const amount = parsePositiveMinorUnits(
        form.getString(SERVICING_FIELDS.amount),
      );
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
