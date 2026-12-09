/**
 * Listing create / duplicate / edit routes.
 *
 * The create and update flows share the form-extraction resources
 * (`listings-form.ts`) and the file-upload handling (`listings-uploads.ts`).
 * This module wires them to the new/edit/duplicate pages.
 */

import { getAllCategories } from "#db/categories.ts";
import { listingGroups } from "#db/groups/table.ts";
import { anyHiddenPackageGroup, groups } from "#db/groups.ts";
import { getImagesByIds } from "#db/images.ts";
import { listingChildren } from "#db/listing-parents.ts";
import {
  adjustListingIncome,
  type ListingAggregateValues,
} from "#db/listings/aggregates.ts";
import {
  getListingWithCount,
  getStoredListingWithCount,
  requireListingWithCount,
} from "#db/listings/records.ts";
import { unique } from "#fp";
import { t } from "#i18n";
import {
  type AuthSession,
  CONTENT_MULTIPART,
  contentMultipartRoute,
  requireContentOr,
  withAuth,
} from "#routes/auth.ts";
import { createIdEntityHandler } from "#routes/entity.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { adminLandingPath, entityReturnPath } from "#shared/admin-pages.ts";
import { toMinorUnits } from "#shared/currency.ts";
import type { FormParams } from "#shared/form-data.ts";
import { currentGuideVideos } from "#shared/guide-videos.ts";
import { type ChosenImage, imageChoicesOf } from "#shared/images/picker.ts";
import {
  CREATE_PHYSICAL_PRODUCT_GUIDE_SLUG,
  listingGuideVideo,
} from "#shared/listing-guide-video.ts";
import { listingImagesEnabled } from "#shared/listing-image-field.ts";
import { unmetRequirementOrNull } from "#shared/listing-template-access.ts";
import {
  dimensionsOf,
  inferTemplate,
  LISTING_TEMPLATES,
  type ListingTemplate,
  submissionRequiresDate,
} from "#shared/listing-templates.ts";
import {
  adminDuplicateListingPage,
  adminListingNewPage,
  adminListingPickerPage,
} from "#templates/admin/listings/form-pages.tsx";
import { listingFormView } from "#templates/fields/listing.ts";
import {
  type AdminSession,
  isListingType,
  type ListingWithCount,
} from "#types";
import { withEntityFromParam } from "./entity-handlers.ts";
import { getListingAndGroups } from "./listing-page-data.ts";
import {
  handleListingEditSuccess,
  parseAggregatesForRole,
  renderListingEditError,
} from "./listings-edit-save.ts";
import {
  buildCreateListingResource,
  buildUpdateListingResource,
  parseListingForm,
} from "./listings-form.ts";
import { copyDuplicatedChildEdges } from "./listings-parents.ts";
import {
  planListingTypeSwitch,
  renderListingSwitchAssignPage,
} from "./listings-switch.ts";
import { processUploadsAndRedirect } from "./listings-uploads.ts";
import { makeMoneyAdjustHandler } from "./money-adjust.ts";

/**
 * No ?template param → show the type-picker card page.
 * ?template=<known-id> → show the seeded, Customise-collapsed create form.
 * ?template=custom or unknown value → show the full form with Customise open.
 */
export const handleNewListingGet: TypedRouteHandler<
  "GET /admin/listing/new"
> = (request) =>
  requireContentOr(request, async (session) => {
    const templateParam = new URL(request.url).searchParams.get("template");
    if (!templateParam) {
      return htmlResponse(adminListingPickerPage(session));
    }
    const gate = chosenTemplateOrPicker(templateParam, session);
    if ("picker" in gate) return gate.picker;
    return renderNewListingPage(session, {
      templateId: gate.template?.id ?? "custom",
    });
  });

/** Look up the operator's chosen listing template. A template whose feature
 * is off is unavailable, so the picker page is given back instead. The create
 * GET gate and the create POST backstop (a form opened while the feature was
 * on, or a crafted POST) share this guard. */
const chosenTemplateOrPicker = (
  templateId: string | null,
  session: AdminSession,
): { template: ListingTemplate | null } | { picker: Response } => {
  const template =
    LISTING_TEMPLATES.find((candidate) => candidate.id === templateId) ?? null;
  return template && unmetRequirementOrNull(template) !== null
    ? { picker: htmlResponse(adminListingPickerPage(session)) }
    : { template };
};

/** The modal title for the guide the page shows. The title names the video
 * that is actually linked, so a fallback says it is the general guide. */
const guideVideoTitleKey = (slug: string): string =>
  slug === CREATE_PHYSICAL_PRODUCT_GUIDE_SLUG
    ? "listings_table.create_physical_product_guide"
    : "listings_table.create_listing_guide";

/** Load every group and render the new-listing form. Shared by the empty-form
 *  GET and the rejected-create re-render, which both fetch the group list then
 *  hand it to {@link adminListingNewPage}. */
const renderNewListingPage = async (
  session: AdminSession,
  opts: NonNullable<Parameters<typeof adminListingNewPage>[2]>,
  status?: number,
): Promise<Response> => {
  const [allGroups, allCategories] = await Promise.all([
    groups.getAll(),
    getAllCategories(),
  ]);
  const guide = listingGuideVideo(currentGuideVideos(), opts.templateId);
  return htmlResponse(
    adminListingNewPage(allGroups, session, {
      ...opts,
      categories: allCategories,
      ...(guide === null
        ? {}
        : {
            guideVideo: {
              title: t(guideVideoTitleKey(guide.slug)),
              url: guide.video,
            },
          }),
    }),
    status,
  );
};

const formToDimensionSource = (form: FormParams) => ({
  date: form.getString("dateDate") || "",
  listingType: isListingType(form.getString("listingType"))
    ? (form.getString("listingType") as "standard" | "daily")
    : ("standard" as const),
  purchaseOnly: form.getFlag("purchaseOnly"),
  recurringPrice: toMinorUnits(Number(form.getString("recurringPrice"))),
  usesLogistics: form.getFlag("usesLogistics"),
});

/**
 * Resolve the effective template id for a POST error re-render.
 *
 * Uses the carried `template_id` hidden field when present. It falls back to
 * inferring a template from the submitted dimensions so a duplicate form
 * (which has no template_id) re-renders with the right collapse state.
 */
const resolveErrorTemplateId = (form: FormParams): string | null => {
  const carried = form.getString("templateId");
  if (carried) return carried;
  return inferTemplate(formToDimensionSource(form))?.id ?? null;
};

/**
 * Copy a duplicated parent's required-child edges onto its new copy, so the
 * copy keeps its gate. The children are not duplicated: the copy references the
 * same child listings.
 *
 * Returns a **warning** when the gate is not copied, because the edges
 * failed re-validation on the copy. A swallowed failure leaves a gateless
 * standalone bookable listing behind a silent success.
 */
const copyEdgesFromDuplicateSource = async (
  form: FormParams,
  newId: number,
): Promise<string | null> => {
  const sourceId = form.getOptionalInt("duplicatedFrom");
  if (sourceId === null) return null;
  // The source's per-package price/quantity is copied onto the copy's membership
  // rows atomically in the create write's afterWrite (see buildCreateListingResource).
  // Here we only carry the parent/child gate.
  const childIds = await listingChildren.getIds(sourceId);
  if (childIds.length === 0) return null;
  // A HIDDEN package's member cannot gate required children. Its members are
  // collapsed to the package name, so a child selector leaks them. A copy
  // that joined a hidden package group must not inherit the source's child
  // edges. Keep it a valid member and tell the operator the gate was not
  // carried over. This mirrors the children endpoint's package invariant that
  // the create path otherwise bypasses. A visible package renders the member's
  // child selector, so its copy keeps the gate.
  if (await anyHiddenPackageGroup(await listingGroups.getIds(newId))) {
    return t("listings_table.duplicate_children_dropped", {
      reason: t("error.package_member_no_children"),
    });
  }
  // The copy was just created in this request, so it always loads.
  const newListing = await requireListingWithCount(newId);
  const error = await copyDuplicatedChildEdges(newListing, childIds);
  return error
    ? t("listings_table.duplicate_children_dropped", { reason: error })
    : null;
};

/** The pictures a rejected physical-product or custom form carried, so its
 *  re-render shows the same pictures under the same ids. */
const formImages = async (
  form: FormParams,
  templateId: string | null,
): Promise<readonly ChosenImage[]> => {
  if (!listingImagesEnabled(templateId)) return [];
  return imageChoicesOf(await getImagesByIds(form.getNumberArray("imageIds")));
};

const renderCreateListingError = async (
  session: AdminSession,
  form: FormParams,
  error: string,
  templateId: string | null,
): Promise<Response> => {
  return renderNewListingPage(
    session,
    {
      customiseOpen: form.getFlag("customise"),
      error,
      images: await formImages(form, templateId),
      // The group checkboxes the operator submitted, so a rejected create
      // re-renders their selection rather than dropping every group.
      selectedCategoryIds: form.getNumberArray("categoryIds"),
      selectedGroupIds: form.getNumberArray("groupIds"),
      templateId,
      values: form.toRenderValues(),
    },
    400,
  );
};

export const handleCreateListing: TypedRouteHandler<"POST /admin/listing"> =
  contentMultipartRoute(async (session, formData) => {
    const form = parseListingForm(formData);

    // Mirror the GET gate: reject a template whose feature is off.
    const chosenTemplateId = form.getString("templateId") || null;
    const gate = chosenTemplateOrPicker(chosenTemplateId, session);
    if ("picker" in gate) return gate.picker;

    // Template-specific date validation: reject a blank date when the operator
    // chose the one-off-event template and has not changed the non-date dims.
    const submittedDims = dimensionsOf(formToDimensionSource(form));
    if (
      submissionRequiresDate(chosenTemplateId, submittedDims) &&
      !form.getString("dateDate")
    ) {
      return renderCreateListingError(
        session,
        form,
        t("listings_table.date_required_for_one_off"),
        chosenTemplateId,
      );
    }

    // Only the physical product and custom forms show the picture field. A
    // create that carries picture ids from any other form is refused. The
    // listing page refuses any other field box it did not show in the same
    // way.
    const collectsImages = listingImagesEnabled(chosenTemplateId);
    const submittedImageIds = form.getNumberArray("imageIds");
    if (submittedImageIds.length > 0 && !collectsImages) {
      return renderCreateListingError(
        session,
        form,
        t("fields.validation.unshown_field"),
        chosenTemplateId,
      );
    }
    const imageIds = collectsImages ? submittedImageIds : [];
    if (
      imageIds.length > 0 &&
      (await getImagesByIds(imageIds)).length !== unique(imageIds).length
    ) {
      return renderCreateListingError(
        session,
        form,
        t("listings_table.image_unavailable"),
        chosenTemplateId,
      );
    }

    const result = await buildCreateListingResource(
      form,
      listingFormView(session.adminLevel, chosenTemplateId),
      imageIds,
    ).create(form);
    if (!result.ok) {
      return renderCreateListingError(
        session,
        form,
        result.error,
        resolveErrorTemplateId(form),
      );
    }
    const childWarning = await copyEdgesFromDuplicateSource(
      form,
      result.row.id,
    );
    // Staff land on the dashboard, which renders flashes. An editor cannot
    // open the dashboard, so they go to the new listing's own page, which
    // renders Flash too. The success message and any upload caveats show.
    const createdRedirect =
      session.adminLevel === "editor"
        ? entityReturnPath("/admin/listings", result.row.id)
        : adminLandingPath(session.adminLevel);
    return processUploadsAndRedirect(
      formData,
      result.row.id,
      createdRedirect,
      t("success.listing_created"),
      undefined,
      childWarning,
    );
  });

type ListingAndGroups = NonNullable<
  Awaited<ReturnType<typeof getListingAndGroups>>
>;
const listingAndGroupsHandler =
  createIdEntityHandler<ListingAndGroups>(getListingAndGroups)(
    requireContentOr,
  );

/** Loads the listing + groups context and renders a page from it. Shared by
 * the duplicate and edit forms. */
const listingAndGroupsPage = (
  renderPage: (
    ctx: ListingAndGroups,
    session: AdminSession,
    request: Request,
  ) => string,
): TypedRouteHandler<"GET /admin/listing/:id"> =>
  listingAndGroupsHandler((ctx, session, request) =>
    htmlResponse(renderPage(ctx, session, request)),
  );

export const handleAdminListingDuplicateGet: TypedRouteHandler<"GET /admin/listing/:id/duplicate"> =
  listingAndGroupsPage((ctx, session) =>
    adminDuplicateListingPage(
      ctx.listing,
      ctx.groups,
      session,
      ctx.selectedGroupIds,
      ctx.selectedCategoryIds,
      ctx.categories,
    ),
  );

export const handleAdminListingEditPost: TypedRouteHandler<
  "POST /admin/listing/:id/edit"
> = (request, { id }) =>
  withAuth(request, CONTENT_MULTIPART, (session, formData) =>
    withEntityFromParam(id, getStoredListingWithCount, async (existing) => {
      // `existing` holds the listing's *stored* values (defaults not
      // overlaid), so a save preserves the listing's own columns.
      const form = parseListingForm(formData);
      // The group checkboxes the operator submitted, so a rejected edit
      // re-renders their selection rather than the saved membership.
      const aggregates = parseAggregatesForRole(session, form);
      if (!aggregates.ok) {
        return renderListingEditError(id, session, form, aggregates.error);
      }
      return saveListingEdit(existing, id, session, form, aggregates, formData);
    }),
  );

/** The save path after the form parses: plan the type switch, save, and render
 * the outcome. */
const saveListingEdit = async (
  existing: ListingWithCount,
  id: number,
  session: AuthSession,
  form: ReturnType<typeof parseListingForm>,
  aggregates: { input: ListingAggregateValues | null; ok: true },
  formData: FormData,
): Promise<Response> => {
  // A switch to booked-by-the-day that leaves bookings without a day
  // cannot save. The POST serves the assign page (nothing written), or
  // carries the organiser's confirmed move into the save below.
  const template = inferTemplate(existing);
  const view = listingFormView(session.adminLevel, template?.id ?? "custom");
  const step = await planListingTypeSwitch(existing, form, view);
  if (step.kind === "invalid") {
    return renderListingEditError(id, session, form, step.error);
  }
  if (step.kind === "page") {
    return renderListingSwitchAssignPage(
      existing,
      session,
      form,
      step.page,
      step.error,
      step.status,
    );
  }
  const confirmed = step.kind === "assign" ? step : null;

  // Build a resource that includes the slug field. Uniqueness is enforced
  // by the record's rule when the row exists.
  const verdict = await buildUpdateListingResource(
    existing,
    view,
    confirmed?.plan,
  ).update(id, form);
  if (verdict.kind === "written") {
    return handleListingEditSuccess(
      verdict.row,
      existing,
      aggregates.input,
      formData,
      id,
      confirmed?.plan,
    );
  }
  if (verdict.kind === "not-found") return notFoundResponse();
  // The organiser is mid-switch, not mid-edit: a refused move (or any save
  // the move cannot fix) is the assign page's business.
  return confirmed
    ? renderListingSwitchAssignPage(
        existing,
        session,
        form,
        confirmed.page,
        verdict.message,
        400,
      )
    : renderListingEditError(id, session, form, verdict.message);
};

/**
 * Handle POST /admin/listing/:id/income — post a manual `writeoff` adjustment so
 * the listing's projected income matches the owner-entered figure (decision 14).
 * Owner-only. The delta is computed from the listing's current projected income.
 */
const adjustListingIncomeForm = makeMoneyAdjustHandler<ListingWithCount>({
  adjust: (listing, target) => adjustListingIncome(listing.id, target),
  editPath: (id) => `/admin/listing/${id}/edit`,
  field: "income",
  load: getListingWithCount,
  logMessage: (listing) => `Listing '${listing.name}' income adjusted`,
  pattern: "/admin/listing/:id/income",
  successMessage: t("listings_table.adjust_income_success"),
});

export const handleAdminListingIncomePost: TypedRouteHandler<
  "POST /admin/listing/:id/income"
> = (request, { id }) => adjustListingIncomeForm(request, id);
