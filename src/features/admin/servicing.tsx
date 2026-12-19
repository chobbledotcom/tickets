/** Admin servicing-event route shell. */

import { getServicingCosts } from "#db/attendees/service-cost-legs.ts";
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
import { fieldById } from "#fp";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  costEditFeedback,
  costRefusalMessage,
  draftFormKind,
  formatCostConfirmation,
  listingsForServicingEdit,
  SERVICING_FIELDS,
  SERVICING_FORM_KINDS,
  SERVICING_REFUSED_STATUS,
  SERVICING_REVISION_FIELD,
  type ServicingPrefill,
  servicingCostRowId,
} from "#routes/admin/servicing/draft.ts";
import { parseCostTarget } from "#routes/admin/servicing/form-model.ts";
import {
  parseServiceInput,
  recordEventCost,
} from "#routes/admin/servicing/input.ts";
import {
  renderServicingList,
  renderServicingPage,
} from "#routes/admin/servicing/page.tsx";
import {
  type AuthSession,
  authPage,
  type Guard,
  type SessionGuard,
} from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import { createEntityHandler, createIdEntityHandler } from "#routes/entity.ts";
import {
  adminRedirect,
  htmlResponse,
  notFoundResponse,
} from "#routes/response.ts";
import {
  type DestinationGates,
  guardedDestinationRoutes,
} from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { setFlashContext } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  selectedListingQuantities,
  selectedStartDate,
} from "#shared/order-select.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { parsePositiveMinorUnits } from "#shared/validation/money.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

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
    listings: listingsForServicingEdit(await getAllListings()),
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
  const listings = listingsForServicingEdit(allListings, event);
  return renderServicingPage({
    costListingNames: costs.some((cost) => cost.listingId !== null)
      ? fieldById("name")(allListings)
      : new Map(),
    costs,
    event,
    guardConflict,
    listings,
    session,
  });
};

const servicingNewGet = (
  pageGuard: SessionGuard<AuthSession>,
): TypedRouteHandler<"GET /admin/servicing/new"> =>
  authPage(pageGuard)((session, request) => renderCreate(request, session));

const servicingListGet = (
  pageGuard: SessionGuard<AuthSession>,
): TypedRouteHandler<"GET /admin/servicing"> =>
  authPage(pageGuard)(async (session) => {
    const [listings, events] = await Promise.all([
      getAllListings(),
      getAllServicingEvents(await requireRequestPrivateKey()),
    ]);
    return renderServicingList(session, events, listings);
  });

const servicingGet =
  (
    pageGuard: SessionGuard<AuthSession>,
  ): TypedRouteHandler<"GET /admin/servicing/:id"> =>
  (request, { id }) =>
    pageGuard(request, async (session) => {
      applyFlash(request);
      const event = await getServicingEvent(id);
      return event
        ? htmlResponse(await renderEdit(event, session))
        : notFoundResponse();
    });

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
  const receipt = await recordEventCost(event, {
    amount,
    listingId,
    memo: form.getString(SERVICING_FIELDS.memo),
    reference: form.has(SERVICING_FIELDS.costIdempotencyKey)
      ? form.getString(SERVICING_FIELDS.costIdempotencyKey)
      : undefined,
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

type ServicingFormGuard = Guard<[session: AuthSession, form: FormParams]>;

const servicingNewPost =
  (
    formGuard: ServicingFormGuard,
  ): TypedRouteHandler<"POST /admin/servicing/new"> =>
  (request) =>
    formGuard(request, async (session, form) => {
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
    });

const servicingEntity =
  createIdEntityHandler<ServicingEvent>(getServicingEvent);

const servicingPost = (
  formGuard: ServicingFormGuard,
): TypedRouteHandler<"POST /admin/servicing/:id"> =>
  servicingEntity(formGuard)(async (event, session, form, _request, { id }) => {
    const kind = draftFormKind(form);
    if (kind === SERVICING_FORM_KINDS.cost) {
      return handleCostPost(event, session, form).catch(missingEventToNotFound);
    }
    if (kind === SERVICING_FORM_KINDS.correction) {
      return refusedEdit(event, session, t("servicing.error.invalid_cost"));
    }
    try {
      const updated = await updateServicingEvent(
        id,
        (current) => parseServiceInput(form, current),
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

const servicingAction = (
  formGuard: ServicingFormGuard,
  run: (id: number) => Promise<Response>,
) => servicingEntity(formGuard)((event) => run(event.id));

const servicingDeletePost = (formGuard: ServicingFormGuard) =>
  servicingAction(formGuard, async (id) => {
    try {
      await deleteServicingEvent(id);
      return adminRedirect("home", {}, t("servicing.success.deleted"), true);
    } catch (err) {
      return missingEventToNotFound(err);
    }
  });

const servicingDuplicatePost = (formGuard: ServicingFormGuard) =>
  servicingAction(formGuard, async (id) => {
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
  formGuard: ServicingFormGuard,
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
  servicingCostEntity(formGuard)(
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

const servicingCostPost = (
  formGuard: ServicingFormGuard,
): TypedRouteHandler<"POST /admin/servicing/:id/cost/:costId"> =>
  costRowMutation(
    formGuard,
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

const servicingCostReversePost = (
  formGuard: ServicingFormGuard,
): TypedRouteHandler<"POST /admin/servicing/:id/cost/:costId/reverse"> =>
  costRowMutation(
    formGuard,
    (costId, revision, id) => reverseServiceCost(costId, revision, id),
    "servicing.success.cost_reversed",
  );

const postWithGuard = <P extends string>(
  build: (formGuard: ServicingFormGuard) => TypedRouteHandler<P>,
) => ({
  post: ({ formGuard }: DestinationGates) => build(formGuard),
});

export const adminHandlers = defineAdminRoutes(
  guardedDestinationRoutes({
    servicing: { get: ({ pageGuard }) => servicingListGet(pageGuard) },
    servicingCost: postWithGuard(servicingCostPost),
    servicingCostReverse: postWithGuard(servicingCostReversePost),
    servicingDelete: postWithGuard(servicingDeletePost),
    servicingDuplicate: postWithGuard(servicingDuplicatePost),
    servicingEdit: {
      get: ({ pageGuard }) => servicingGet(pageGuard),
      ...postWithGuard(servicingPost),
    },
    servicingNew: {
      get: ({ pageGuard }) => servicingNewGet(pageGuard),
      ...postWithGuard(servicingNewPost),
    },
  }),
);
