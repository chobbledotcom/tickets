/**
 * First-class image library admin routes.
 */

import { imageTargetsPart } from "#db/images.ts";
import { records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  type AuthSession,
  CONTENT_FORM,
  CONTENT_MULTIPART,
  contentPage,
  contentResponsePage,
  formGuard,
  requireContentOr,
  withAuth,
} from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import { createIdEntityHandler, type IdRouteHandler } from "#routes/entity.ts";
import {
  adminRedirect,
  htmlResponse,
  jsonResponse,
  notFoundResponse,
} from "#routes/response.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { getSearchParam } from "#routes/url.ts";
import type { FormParams } from "#shared/form-data.ts";
import { imageOptionsOf } from "#shared/images/picker.ts";
import { parseItemLinkTargets } from "#shared/item-links/form.ts";
import { readItemLinkChoices } from "#shared/item-links/options.ts";
import { imageRecord } from "#shared/records/images.ts";
import { featureGate, type ResponseHandler } from "#shared/response-steps.ts";
import type { DeleteVerdict, WriteVerdict } from "#shared/rest/record.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import {
  adminImageDeletePage,
  adminImageEditPage,
  adminImageNewPage,
  getImagePages,
  type ImageEditContent,
  imageEditBody,
} from "#templates/admin/images.tsx";
import type { Image } from "#types";
import { withUploadedImage } from "./image-upload.ts";

/** The search value that asks the edit route for the form body alone, the way
 *  the image grid's modal shows it. */
const MODAL_VIEW = "modal";

const withStorageEnabled = featureGate(isStorageEnabled, () =>
  adminRedirect("images", {}, t("images.storage_off"), false, { status: 503 }),
);
const imageHandler = createIdEntityHandler<Image>(records.images.find);
type ImagePost = (
  image: Image,
  form: FormParams,
  session: AuthSession,
) => Promise<Response>;
const imagePost = imageHandler(formGuard(CONTENT_FORM));
const imageHandlers = {
  get: imageHandler(requireContentOr),
  post: (action: ImagePost): IdRouteHandler =>
    imagePost((image, session, form) =>
      withStorageEnabled(() => action(image, form, session)),
    ),
};

const handleImagesListGet: TypedRouteHandler<"GET /admin/images"> = contentPage(
  async (session) =>
    getImagePages().listPage(
      isStorageEnabled() ? await imageRecord.getAll() : [],
      session,
    ),
);

const handleImageNewGet: TypedRouteHandler<"GET /admin/images/new"> =
  contentResponsePage((session) =>
    withStorageEnabled(() => htmlResponse(adminImageNewPage(session))),
  );

const handleImageCreatePost: TypedRouteHandler<"POST /admin/images"> = (
  request,
) =>
  withAuth(request, CONTENT_MULTIPART, (_session, formData) =>
    withStorageEnabled(() =>
      withUploadedImage(formData, "/admin/images/new", (image) =>
        adminRedirect("imageEdit", { id: image.id }, t("images.created"), true),
      ),
    ),
  );

const handleImageEditGet: TypedRouteHandler<"GET /admin/images/:id/edit"> =
  imageHandlers.get((image, session, request) =>
    withStorageEnabled(async () => {
      if (image.deletePending)
        return adminRedirect(
          "imageDelete",
          { id: image.id },
          t("images.delete.pending"),
          false,
          { status: 409 },
        );
      // The modal shows the form alone. Its save answers the library page, so
      // the modal takes no flash of its own.
      const modal = getSearchParam(request, MODAL_VIEW) !== "";
      if (!modal) applyFlash(request);
      const links = await readItemLinkChoices(
        session.adminLevel,
        imageTargetsPart(image.id),
      );
      const content: ImageEditContent = { image, ...links };
      return htmlResponse(
        modal
          ? String(imageEditBody(content))
          : adminImageEditPage({ ...content, session }),
      );
    }),
  );

const handleImageEditPost: TypedRouteHandler<"POST /admin/images/:id/edit"> =
  imageHandlers.post(async (image, form, session) => {
    const verdict = await imageRecord.update(
      image.id,
      {
        altText: form.getString("altText"),
        filename: image.filename,
        filenameThumb: image.filenameThumb,
        items: parseItemLinkTargets(form, "imageItems"),
        name: form.getString("name"),
        preserveHiddenWarehouseLinks: !settingsRead.features.warehouse,
        skipMissingItems: true,
      },
      undefined,
      { session },
    );
    // A save answers the library list. The full page load then drops the modal
    // and shows the updated grid.
    return answerImageWrite(
      verdict,
      () => adminRedirect("images", {}, t("images.updated"), true),
      notFoundResponse,
      (message, status) => imageRefusal("imageEdit", image.id, message, status),
    );
  });

const imageRefusal = (
  destination: "imageEdit" | "imageDelete",
  id: number,
  message: string,
  status = 422,
): Response => adminRedirect(destination, { id }, message, false, { status });

const handleImageDeleteGet: TypedRouteHandler<"GET /admin/images/:id/delete"> =
  imageHandlers.get((image, session, request) =>
    withStorageEnabled(() => {
      applyFlash(request);
      return htmlResponse(adminImageDeletePage(image, session));
    }),
  );

const confirmDelete = (form: FormParams, image: Image): string | null =>
  form.getString("confirmIdentifier") === image.name
    ? null
    : t("images.delete.mismatch");

const handleImageDeletePost: TypedRouteHandler<"POST /admin/images/:id/delete"> =
  imageHandlers.post(async (image, form, session) => {
    const mismatch = confirmDelete(form, image);
    if (mismatch) {
      return imageRefusal("imageDelete", image.id, mismatch);
    }
    const verdict = await imageRecord.remove(image.id, undefined, { session });
    return answerImageWrite(
      verdict,
      notFoundResponse,
      () => adminRedirect("images", {}, t("images.deleted"), true),
      (message, status) =>
        imageRefusal("imageDelete", image.id, message, status),
    );
  });

/** The image list the image picker offers, in the library's name order. The
 *  picker shows the thumbnails, and the rich editor shows the full image for
 *  an inserted short-form img#id reference. */
const handleImageOptionsGet: TypedRouteHandler<"GET /admin/images/options"> =
  contentResponsePage(async () => {
    const images = isStorageEnabled() ? await imageRecord.getAll() : [];
    return jsonResponse({
      images: imageOptionsOf(images.filter((image) => !image.deletePending)),
    });
  });

/** Answer one image write: its success redirect, its refusal, or a 404. Each
 *  call passes `notFoundResponse` for the outcome its verdict union cannot
 *  carry: an update never answers "deleted", and a delete never "written". */
const answerImageWrite = async <Row>(
  verdict: WriteVerdict<Row> | DeleteVerdict,
  written: ResponseHandler<[row: Row]>,
  deleted: ResponseHandler,
  refused: ResponseHandler<[message: string, status?: number]>,
): Promise<Response> => {
  if (verdict.kind === "refused")
    return refused(verdict.message, verdict.status);
  if (verdict.kind === "not-found") return notFoundResponse();
  if (verdict.kind === "written") return written(verdict.row);
  return deleted();
};

export const adminHandlers = defineAdminRoutes({
  "GET /admin/images": handleImagesListGet,
  "GET /admin/images/:id/delete": handleImageDeleteGet,
  "GET /admin/images/:id/edit": handleImageEditGet,
  "GET /admin/images/new": handleImageNewGet,
  "GET /admin/images/options": handleImageOptionsGet,
  "POST /admin/images": handleImageCreatePost,
  "POST /admin/images/:id/delete": handleImageDeletePost,
  "POST /admin/images/:id/edit": handleImageEditPost,
});
