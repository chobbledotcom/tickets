/**
 * Creating and saving attendees. Viewing one renders through `attendee-page.ts`.
 * The calendar deep-links a create with `?select_<id>=1&start_date=…`.
 *
 * A failure re-renders the submitted form in place and never redirects. Entered
 * data and per-line errors then survive without a stash that must live until
 * the next GET.
 */

import { attendeeStatuses } from "#db/attendee-statuses.ts";
import {
  existingByKeyMap,
  existingListingIds,
  loadExistingLines,
  removedLineAnswersFor,
} from "#db/attendees/atomic-update.ts";
import type { StoredBooking } from "#db/attendees/booking-review.ts";
import { getAllListings } from "#db/listings/records.ts";
import { logisticsAgents } from "#db/logistics-agents.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { parseQuestionAnswers } from "#db/questions/parsing.ts";
import { getQuestionsWithListingIds } from "#db/questions/queries.ts";
import { settingsRead } from "#db/settings/read.ts";
import { fieldById, identity, mapById } from "#fp";
import { t } from "#i18n";
import { parseEditLineAnswers } from "#routes/admin/attendee-form-answers.ts";
import { resolveSharedDates } from "#routes/admin/attendee-form-dates.ts";
import {
  type ParsedAttendeeForm,
  parseAttendeeForm,
  resolveStatusId,
} from "#routes/admin/attendee-form-model.ts";
import {
  buildConflictEditForm,
  hasReviewedLines,
  reconcileEditLines,
  reviewedDates,
} from "#routes/admin/attendee-form-review.ts";
import {
  applyCreate,
  applyEdit,
  type LogisticsPlan,
  type SaveOutcome,
} from "#routes/admin/attendee-form-save.ts";
import { validateParsedForm } from "#routes/admin/attendee-form-validation.ts";
import { parseLogisticsPlan } from "#routes/admin/attendee-logistics.ts";
import { attendeePage } from "#routes/admin/attendee-page.ts";
import {
  buildCreateForm,
  buildEditFormFromAttendee,
  buildTemplateData,
  getRenderListings,
  loadAttendeeForEdit,
  loadPackagePaths,
  type PackagePath,
  packagesByListingIdFrom,
} from "#routes/admin/attendee-page-data.ts";
import {
  type EditQuestions,
  emptySelectedQuestionAnswers,
  loadQuestionsForExisting,
} from "#routes/admin/attendee-questions.ts";
import { type AuthSession, withAuth } from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { formPolicyAt, pageGuardRun } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { getSearchParam } from "#routes/url.ts";
import {
  keepIndividualDates,
  type SharedDates,
} from "#shared/booking-timing.ts";
import {
  ATTENDEE_DEMO_FIELDS,
  loadAfterDemoOverrides,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import { idSet } from "#shared/fp-records.ts";
import { guideVideoFor } from "#shared/guide-video.ts";
import { currentGuideVideos } from "#shared/guide-videos.ts";
import {
  selectedListingQuantities,
  selectedStartDate,
} from "#shared/order-select.ts";
import { confirmedTaxSavePlanOrNull } from "#shared/tax/save.ts";
import type { AttendeeFormTemplateData } from "#templates/admin/attendee-form/types.ts";
import {
  AttendeeFormPanel,
  attendeeFormPage,
} from "#templates/admin/attendee-form.tsx";
import type { Attendee, ListingWithCount } from "#types";

/** Add the guide video to a create form. Edit pages have no link. */
const withCreateGuideVideo = (
  data: AttendeeFormTemplateData,
): AttendeeFormTemplateData => {
  const video = guideVideoFor(currentGuideVideos(), "add-a-customer");
  return video === null ? data : { ...data, guideVideoUrl: video.video };
};

/** Handle GET /admin/attendees/new — render the create form, pre-filled from a
 * calendar deep link when present. */
export const handleAttendeeNewGet: TypedRouteHandler<
  "GET /admin/attendees/new"
> = (request) =>
  pageGuardRun("/admin/attendees/new", request, async (session) => {
    applyFlash(request);
    const [renderListings, paths] = await Promise.all([
      getRenderListings([]),
      loadPackagePaths(),
    ]);
    const params = new URL(request.url).searchParams;
    const parsed = buildCreateForm(
      renderListings,
      paths,
      selectedListingQuantities(params),
      selectedStartDate(params),
    );
    const data = await buildTemplateData(paths, parsed, null, {
      returnUrl: getSearchParam(request, "return_url"),
    });
    return htmlResponse(attendeeFormPage(withCreateGuideVideo(data), session));
  });

// ---------------------------------------------------------------------------
// POST handlers — shared submit logic
// ---------------------------------------------------------------------------

/** Everything the submit handler needs about an attendee being edited. */
type EditContext = EditQuestions & {
  attendee: Attendee | null;
  existingByKey: Map<string, StoredBooking>;
};

const EMPTY_EDIT_CONTEXT: EditContext = {
  attendee: null,
  existingByKey: new Map(),
  ...emptySelectedQuestionAnswers(),
};

/** Edit mode: load the attendee, its existing lines (indexed by key), and its
 * question/answer context. Returns null when the attendee does not exist. */
const loadEditContext = async (
  attendeeId: number,
): Promise<EditContext | null> => {
  const loaded = await loadAttendeeForEdit(attendeeId);
  if (!loaded) return null;
  return {
    attendee: loaded.attendee,
    existingByKey: existingByKeyMap(loaded.existing),
    ...(await loadQuestionsForExisting(attendeeId, loaded.existing)),
  };
};

/** Re-render the submitted form in place: the bare create page in create
 * mode, the entity page's Edit tab in edit mode. Entered values and their
 * errors survive deterministically, with no redirect or stash involved. */
const renderSubmittedForm = (
  session: AuthSession,
  data: AttendeeFormTemplateData,
  status = 422,
): Promise<Response> =>
  data.attendee === null
    ? Promise.resolve(
        htmlResponse(
          attendeeFormPage(withCreateGuideVideo(data), session),
          status,
        ),
      )
    : attendeePage.renderPage(session, data.attendee.id, "edit", {
        panel: () => Promise.resolve(AttendeeFormPanel({ data })),
        status,
      });

type ShowSubmitErrors = (
  errors: Parameters<typeof buildTemplateData>[3],
  override?: {
    readonly assigned: EditQuestions["assigned"];
    readonly hasMixedTimings: boolean;
    readonly parsed: ParsedAttendeeForm;
    readonly paths: PackagePath[];
    readonly status: number;
  },
) => Promise<Response>;

const renderBookingConflict = async (
  attendee: Attendee,
  parsed: ParsedAttendeeForm,
  showErrors: ShowSubmitErrors,
): Promise<Response> => {
  const freshExisting = await loadExistingLines(attendee.id);
  const [renderListings, packagePaths, assigned] = await Promise.all([
    getRenderListings(freshExisting),
    loadPackagePaths(),
    getQuestionsWithListingIds(existingListingIds(freshExisting)),
  ]);
  const fresh = buildEditFormFromAttendee(
    attendee,
    freshExisting,
    renderListings,
    packagePaths,
  );
  return showErrors(
    { saveError: t("error.booking_changed") },
    {
      assigned,
      hasMixedTimings: fresh.hasMixedTimings,
      parsed: buildConflictEditForm(parsed, fresh.parsed),
      paths: packagePaths,
      status: 409,
    },
  );
};

const replyToSave = (outcome: SaveOutcome, showErrors: ShowSubmitErrors) =>
  outcome.ok
    ? outcome.response
    : showErrors(
        { saveError: outcome.saveError },
        { status: outcome.reason === "no_lines" ? 422 : 409 },
      );

/** Validate the booking and scoped answers against the same rows the edit saves. */
const submitEdit = async (
  form: FormParams,
  parsed: ParsedAttendeeForm,
  attendee: Attendee,
  { existingByKey, questions }: EditContext,
  sharedDates: SharedDates,
  logisticsPlan: LogisticsPlan,
  showErrors: ShowSubmitErrors,
): Promise<Response> => {
  const bookingQuestions = questions.filter(({ id }) =>
    form.has(`question${id}`),
  );
  const bookingAnswers = parseQuestionAnswers({ optional: true })(
    form,
    bookingQuestions,
  );
  if (!bookingAnswers.ok)
    return showErrors({ formError: bookingAnswers.error });
  const reconciled = reconcileEditLines(parsed, existingByKey, sharedDates);
  if (!reconciled.ok) {
    return renderBookingConflict(attendee, parsed, showErrors);
  }
  const { desired } = reconciled;
  const lineAnswers = await parseEditLineAnswers(
    form,
    attendee.id,
    desired,
    existingByKey,
  );
  if (!lineAnswers.ok) return showErrors({ formError: lineAnswers.error });
  const answers =
    bookingQuestions.length === 0 && lineAnswers.value.length === 0
      ? null
      : {
          answerIds: bookingAnswers.answerIds,
          lineAnswers: lineAnswers.value,
          replaceBookingAnswers: bookingQuestions.map(({ id }) => id),
          textAnswers: bookingAnswers.textAnswers,
        };
  const taxPlan = await confirmedTaxSavePlanOrNull(
    attendee.id,
    form.getString("taxPreview"),
  );
  if (taxPlan === null) {
    return showErrors(
      { saveError: t("attendee_form.tax_changed") },
      { status: 409 },
    );
  }
  const outcome = await applyEdit(
    attendee.id,
    parsed,
    attendee,
    desired,
    answers,
    logisticsPlan,
    existingByKey,
    taxPlan,
    removedLineAnswersFor(form.getFlag("delete_removed_answers")),
  );
  if (!outcome.ok && outcome.reason === "booking_changed") {
    return renderBookingConflict(attendee, parsed, showErrors);
  }
  return replyToSave(outcome, showErrors);
};

/** Common submit handler for create + edit. `attendeeId` is null in create. */
const handleSubmit =
  (mode: "create" | "edit", attendeeId: number | null) =>
  (request: Request): Promise<Response> =>
    withAuth(request, formPolicyAt("/admin/attendees/new"), (session, form) =>
      handleSubmitInner(mode, attendeeId, session, form),
    );

/** Inner submit logic — parse, validate, then run the atomic create or edit. */
const handleSubmitInner = async (
  mode: "create" | "edit",
  attendeeId: number | null,
  session: AuthSession,
  form: FormParams,
): Promise<Response> => {
  const edit = await loadAfterDemoOverrides(form, ATTENDEE_DEMO_FIELDS, () =>
    mode === "edit" && attendeeId !== null
      ? runWithPrimaryReads(() => loadEditContext(attendeeId))
      : Promise.resolve(EMPTY_EDIT_CONTEXT),
  );
  if (edit === null) return notFoundResponse();
  const {
    atBooking,
    attendee,
    existingByKey,
    questions,
    selectedAnswerIds,
    selectedTextAnswers,
  } = edit;

  const allListings = await getAllListings();
  const listingsById = mapById(identity<ListingWithCount>)(allListings);
  const sharedDates = resolveSharedDates(
    [...existingByKey.values()],
    fieldById("listingType")(allListings),
  );
  // Coerce a missing/blank status back to the public default (the form offers
  // no "no status" choice) — the same resolver the template pre-selects with.
  const [statuses, paths] = await Promise.all([
    attendeeStatuses.getAll(),
    loadPackagePaths(),
  ]);
  const rawParsed = parseAttendeeForm(
    form,
    listingsById,
    existingByKey,
    packagesByListingIdFrom(paths),
    sharedDates.dayCount,
  );
  const parsed: ParsedAttendeeForm = {
    ...rawParsed,
    statusId: resolveStatusId(rawParsed.statusId, statuses),
  };
  const renderOpts = {
    atBooking,
    hasMixedTimings: hasReviewedLines(parsed)
      ? reviewedDates(parsed).hasMixedTimings
      : sharedDates.hasMixedTimings,
    lineAnswerInput: form,
    mixedTimingsReplacing:
      sharedDates.hasMixedTimings && !keepIndividualDates(sharedDates, parsed),
    questions,
    returnUrl: parsed.returnUrl,
    selectedAnswerIds,
    selectedTextAnswers,
  };

  const result = validateParsedForm(parsed);
  // Re-render the submitted form in place with the given errors merged onto
  // the render options — the validation and save failure paths share this.
  const showErrors: ShowSubmitErrors = async (errors, override) =>
    renderSubmittedForm(
      session,
      await buildTemplateData(
        override?.paths ?? paths,
        override?.parsed ?? result.values,
        attendee && { assigned: override?.assigned ?? edit.assigned, attendee },
        {
          ...renderOpts,
          hasMixedTimings:
            override?.hasMixedTimings ?? renderOpts.hasMixedTimings,
          ...errors,
        },
      ),
      override?.status,
    );
  if (
    attendee !== null &&
    parsed.lines.some((line) => line.reviewed === null)
  ) {
    return renderBookingConflict(attendee, parsed, showErrors);
  }
  if (!result.valid) {
    return showErrors(
      {
        attendeeError: result.attendeeError,
        dateError: result.dateError,
        formError: result.formError,
      },
      { status: result.formError ? 409 : 422 },
    );
  }

  // The logistics plan is read from the submitted agent selects (only when the
  // feature is on). It is applied after the booking rows exist.
  const logisticsPlan = settingsRead.features.logistics
    ? parseLogisticsPlan(
        form,
        parsed.lines,
        idSet(await logisticsAgents.getAll()),
      )
    : null;

  // Only edit mode loads an attendee.
  if (attendee !== null) {
    return submitEdit(
      form,
      parsed,
      attendee,
      edit,
      sharedDates,
      logisticsPlan,
      showErrors,
    );
  }
  const outcome = await applyCreate(parsed, logisticsPlan, listingsById);
  return replyToSave(outcome, showErrors);
};

// ---------------------------------------------------------------------------
// POST route exports
// ---------------------------------------------------------------------------

/** Handle POST /admin/attendees/new — create a new attendee. */
export const handleAttendeeNewPost: TypedRouteHandler<"POST /admin/attendees/new"> =
  handleSubmit("create", null);

/** Handle POST /admin/attendees/:attendeeId — update an existing attendee. */
export const handleAttendeeEditPost: TypedRouteHandler<
  "POST /admin/attendees/:attendeeId"
> = (request, { attendeeId }) => handleSubmit("edit", attendeeId)(request);
