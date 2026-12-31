/**
 * First-class image library admin routes.
 */

import { imageTargetsPart } from "#db/images.ts";
import { settingsRead } from "#db/settings/read.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { applyFlash } from "#features/http/csrf.ts";
import {
  createIdEntityHandler,
  type IdRouteHandler,
} from "#features/http/entity.ts";
import {
  adminRedirect,
  htmlResponse,
  jsonResponse,
  notFoundResponse,
} from "#features/http/response.ts";
import {
  type DestinationGates,
  guardedDestinationRoutes,
} from "#features/http/route-gates.ts";
import { getSearchParam } from "#features/http/url.ts";
import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import { itemLinkKindRefusal } from "#shared/images/library.ts";
import { imageOptionsOf } from "#shared/images/picker.ts";
import { parseItemLinkTargets } from "#shared/item-links/form.ts";
import { readItemLinkChoices } from "#shared/item-links/options.ts";
import { ItemLinkTypeSchema } from "#shared/item-links/target.ts";
import { featureGate, type ResponseHandler } from "#shared/response-steps.ts";
import type { DeleteVerdict, WriteVerdict } from "#shared/rest/record.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { Image } from "#types";
import { imageRecord } from "./record.ts";
import {
  adminImageDeletePage,
  adminImageEditPage,
  adminImageNewPage,
  getImagePages,
  type ImageEditContent,
  imageEditBody,
} from "./templates.tsx";
import { withUploadedImage } from "./upload.ts";

/** The search value that asks the edit route for the form body alone, the way
 *  the image grid's modal shows it. */
const MODAL_VIEW = "modal";

const withStorageEnabled = featureGate(isStorageEnabled, () =>
  adminRedirect("images", {}, t("images.storage_off"), false),
);
const imageHandler = createIdEntityHandler<Image>(imageRecord.load);
type ImageRender = (
  image: Image,
  session: AuthSession,
  request: Request,
) => Response | Promise<Response>;
type ImagePost = (
  image: Image,
  form: FormParams,
  session: AuthSession,
) => Promise<Response>;
const imageHandlers = {
  get:
    (action: ImageRender) =>
    ({ pageGuard }: DestinationGates): IdRouteHandler =>
      imageHandler(pageGuard)((image, session, request) =>
        withStorageEnabled(() => action(image, session, request)),
      ),
  post:
    (action: ImagePost) =>
    ({ formGuard }: DestinationGates): IdRouteHandler =>
      imageHandler(formGuard)((image, session, form) =>
        withStorageEnabled(() => action(image, form, session)),
      ),
};

const handleImagesListGet = async (session: AuthSession): Promise<string> =>
  getImagePages().listPage(
    isStorageEnabled() ? await imageRecord.getAll() : [],
    session,
  );

const handleImageNewGet = (
  session: AuthSession,
): Response | Promise<Response> =>
  withStorageEnabled(() => htmlResponse(adminImageNewPage(session)));

const handleImageCreatePost = (
  _session: AuthSession,
  formData: FormData,
): Response | Promise<Response> =>
  withStorageEnabled(() =>
    withUploadedImage(formData, "/admin/images/new", (image) =>
      adminRedirect("imageEdit", { id: image.id }, t("images.created"), true),
    ),
  );

const handleImageEditGet = imageHandlers.get(
  async (image, session, request) => {
    if (image.deletePending)
      return adminRedirect(
        "imageDelete",
        { id: image.id },
        t("images.delete.pending"),
        false,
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
  },
);

const handleImageEditPost = imageHandlers.post(async (image, form, session) => {
  const targets = parseItemLinkTargets(form, "imageItems");
  if (!targets.ok) {
    return imageRefusalRedirect("imageEdit", image.id, targets.error);
  }
  const features = settingsRead.features;
  const preserveHiddenKinds = ItemLinkTypeSchema.options.filter(
    (kind) => itemLinkKindRefusal(session.adminLevel, features, kind) !== null,
  );
  const verdict = await imageRecord.update(
    image.id,
    {
      altText: form.getString("altText"),
      filename: image.filename,
      filenameThumb: image.filenameThumb,
      items: targets.value,
      name: form.getString("name"),
      preserveHiddenKinds,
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
    (message) => imageRefusalRedirect("imageEdit", image.id, message),
  );
});

/** Send a refused image write back to its edit or delete page. */
const imageRefusalRedirect = (
  destination: "imageEdit" | "imageDelete",
  id: number,
  message: string,
): Response => adminRedirect(destination, { id }, message, false);

const handleImageDeleteGet = imageHandlers.get((image, session, request) => {
  applyFlash(request);
  return htmlResponse(adminImageDeletePage(image, session));
});

const confirmDelete = (form: FormParams, image: Image): string | null =>
  form.getString("confirmIdentifier") === image.name
    ? null
    : t("images.delete.mismatch");

const handleImageDeletePost = imageHandlers.post(
  async (image, form, session) => {
    const mismatch = confirmDelete(form, image);
    if (mismatch) {
      return imageRefusalRedirect("imageDelete", image.id, mismatch);
    }
    const verdict = await imageRecord.remove(image.id, undefined, { session });
    return answerImageWrite(
      verdict,
      notFoundResponse,
      () => adminRedirect("images", {}, t("images.deleted"), true),
      (message) => imageRefusalRedirect("imageDelete", image.id, message),
    );
  },
);

/** The image list the image picker offers, in the library's name order. The
 *  picker shows the thumbnails, and the rich editor shows the full image for
 *  an inserted short-form img#id reference. */
const handleImageOptionsGet = async (): Promise<Response> => {
  const images = isStorageEnabled() ? await imageRecord.getAll() : [];
  return jsonResponse({
    images: imageOptionsOf(images.filter((image) => !image.deletePending)),
  });
};

/** Answer one image write: its success redirect, its refusal, or a 404. Each
 *  call passes `notFoundResponse` for the outcome its verdict union cannot
 *  carry: an update never answers "deleted", and a delete never "written". */
const answerImageWrite = async <Row>(
  verdict: WriteVerdict<Row> | DeleteVerdict,
  written: ResponseHandler<[row: Row]>,
  deleted: ResponseHandler,
  refused: ResponseHandler<[message: string]>,
): Promise<Response> => {
  if (verdict.kind === "refused") return refused(verdict.message);
  if (verdict.kind === "not-found") return notFoundResponse();
  if (verdict.kind === "written") return written(verdict.row);
  return deleted();
};

export const adminHandlers = defineAdminRoutes(
  guardedDestinationRoutes({
    imageDelete: { get: handleImageDeleteGet, post: handleImageDeletePost },
    imageEdit: { get: handleImageEditGet, post: handleImageEditPost },
    imageNew: { get: ({ responsePage }) => responsePage(handleImageNewGet) },
    imageOptions: {
      get: ({ responsePage }) => responsePage(handleImageOptionsGet),
    },
    images: {
      get: ({ page }) => page(handleImagesListGet),
      post: ({ multipart }) => multipart(handleImageCreatePost),
    },
  }),
);
