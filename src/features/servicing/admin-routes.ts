/** Admin servicing-event route shell. */

import { readPage } from "#db/fill-together.ts";
import {
  allListingsPart,
  getAllListings,
  listingNamesByIds,
} from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { type AuthSession, withAuth } from "#features/auth.ts";
import { applyFlash } from "#features/csrf.ts";
import {
  createEntityHandler,
  createIdEntityHandler,
} from "#features/entity.ts";
import {
  adminRedirect,
  htmlResponse,
  notFoundResponse,
} from "#features/response.ts";
import {
  authPageAt,
  formGuardAt,
  formPolicyAt,
  pageGuardAt,
} from "#features/route-gates.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import { fieldById } from "#fp";
import { t } from "#i18n";
import { setFlashContext } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { maxLengthError } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  selectedListingQuantities,
  selectedStartDate,
} from "#shared/order-select.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { parsePositiveMinorUnits } from "#shared/validation/money.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { type ServicingCostRecord, servicingCostsPart } from "./cost-legs.ts";
import { type CostEditResult, isServiceCostRefusal } from "./cost-rules.ts";
import {
  allServicingEventsPart,
  createServicingEvent,
  deleteServicingEvent,
  duplicateServicingEvent,
  editServiceCost,
  getServicingEvent,
  reverseServiceCost,
  type ServicingEvent,
  servicingEventPart,
  updateServicingEvent,
} from "./db.ts";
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
} from "./draft.ts";
import { ServicingInputError, ServicingNotFoundError } from "./errors.ts";
import { parseCostTarget } from "./form-model.ts";
import { parseServiceInput, recordEventCost } from "./input.ts";
import { renderServicingList, renderServicingPage } from "./page.tsx";
import { StaleServicingEditError } from "./rules.ts";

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

const renderEdit = (
  event: ServicingEvent,
  session: AuthSession,
  costs: ServicingCostRecord[],
  allListings: Awaited<ReturnType<typeof getAllListings>>,
  guardConflict = false,
): string => {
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

const handleServicingNewGet: TypedRouteHandler<"GET /admin/servicing/new"> =
  authPageAt("/admin/servicing/new")((session, request) =>
    renderCreate(request, session),
  );

const handleServicingListGet: TypedRouteHandler<"GET /admin/servicing"> =
  authPageAt("/admin/servicing")(async (session) => {
    const { events, listings } = await readPage({
      events: allServicingEventsPart(await requireRequestPrivateKey()),
      listings: allListingsPart(),
    });
    return renderServicingList(session, events, listings);
  });

const handleServicingGet: TypedRouteHandler<"GET /admin/servicing/:id"> = (
  request,
  { id },
) =>
  pageGuardAt("/admin/servicing/:id")(request, async (session) => {
    applyFlash(request);
    const { costs, event, listings } = await readPage({
      costs: servicingCostsPart(id),
      event: servicingEventPart(id),
      listings: allListingsPart(),
    });
    return event
      ? htmlResponse(renderEdit(event, session, costs, listings))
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
  const { costs, listings } = await readPage({
    costs: servicingCostsPart(event.id),
    listings: allListingsPart(),
  });
  return htmlResponse(
    renderEdit(event, session, costs, listings, conflict),
    status,
  );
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
  if (amount === null) {
    return refusedEdit(
      event,
      session,
      t("servicing.error.invalid_cost_amount"),
    );
  }
  if (target === null) {
    return refusedEdit(event, session, t("servicing.error.invalid_cost"));
  }
  const memo = form.getString(SERVICING_FIELDS.memo);
  const memoError = maxLengthError(
    t("servicing.column.note"),
    MAX_INPUT_LENGTH,
    memo,
  );
  if (memoError !== null) return refusedEdit(event, session, memoError);
  const listingId = target.kind === "listing" ? target.listingId : null;
  const receipt = await recordEventCost(event, {
    amount,
    listingId,
    memo,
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

/* jscpd:ignore-start -- static route registry, not code */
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
/* jscpd:ignore-end */
