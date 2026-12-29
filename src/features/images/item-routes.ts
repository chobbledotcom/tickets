/**
 * Shared image-tab loaders and handlers for image_uses-backed entities.
 */

import { logActivity } from "#db/activity-log.ts";
import { projectPart } from "#db/fill-together.ts";
import { chooseItemImages } from "#db/image-selection.ts";
import { imageChoicesPart, moveItemImage } from "#db/images.ts";
import { servedRoutes } from "#features/admin/route-tables.ts";
import {
  type AuthPolicy,
  type AuthSession,
  formGuard,
  formPolicyFor,
  multipartPolicyFor,
  withAuth,
} from "#features/auth.ts";
import { createEntityHandler, withEntity } from "#features/entity.ts";
import { notFoundResponse, redirect } from "#features/response.ts";
import type { RouteHandlerFn, RouteParams } from "#features/router.ts";
import { byId, requiredMapValue } from "#fp";
import { t } from "#i18n";
import { IMAGE_TAILS } from "#shared/admin-surface/record-area.ts";
import {
  adminDestinationAt,
  adminDestinationAtOrNull,
} from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import {
  type ItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import type { IdRow } from "#shared/ordered-list.ts";
import {
  type OrderedListRoutes,
  orderedListRoutes,
} from "#shared/ordered-list-routes.ts";
import { IMAGE_ORDERS } from "#shared/ordered-lists.ts";
import type { ChangeOrder } from "#shared/reorder.ts";
import { fillRoutePattern } from "#shared/route-pattern.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { parseIdList } from "#shared/validation/params.ts";
import type { Image } from "#types";
import { withUploadedImage } from "./upload.ts";

/** The record facts every image panel needs. */
export type ImagePanelRecord<T> = {
  itemType: ItemLinkType;
  load: (id: number) => Promise<T | null>;
  nameOf: (item: T) => string;
};

/** The pages and route policies one image panel uses. */
type ImagePanelWiring = {
  disabledPath: (id: number) => string;
  formPolicy: AuthPolicy<"form">;
  multipartPolicy: AuthPolicy<"multipart"> | null;
  path: (id: number) => string;
};

type ItemImageConfig<T> = ImagePanelRecord<T> & ImagePanelWiring;

const imagesInOrder = (options: Image[], selected: number[]): Image[] => {
  if (selected.length === 0) return [];
  const images = byId(options);
  return selected.map((id) => requiredMapValue(images, id));
};

export const itemImagesPart = (
  itemType: ItemLinkType,
  itemId: number,
  path: string,
) => {
  const target = itemLinkTargets.of(itemType)(itemId);
  return projectPart(imageChoicesPart(target), ({ options, selected }) => ({
    action: `${path}/images`,
    allImages: options,
    linkedImages: imagesInOrder(options, selected),
    reorder: IMAGE_ORDERS[itemType].column(itemId),
    uploadAction: `${path}/images/upload`,
  }));
};

const storageDisabledResponse = <T>(
  config: ItemImageConfig<T>,
  itemId: number,
): Response =>
  redirect(config.disabledPath(itemId), t("images.storage_off"), false);

const withStorageBackedItem =
  <T>(config: ItemImageConfig<T>) =>
  (
    item: T,
    itemId: number,
    action: (item: T, itemId: number) => Promise<Response>,
  ): Promise<Response> =>
    isStorageEnabled()
      ? action(item, itemId)
      : Promise.resolve(storageDisabledResponse(config, itemId));

/** The image handlers of one kind of record: save the chosen images, and
 *  upload one. */
type ItemImageHandlers = {
  set: RouteHandlerFn;
  upload: RouteHandlerFn | null;
};

/** How one kind of record reads and stores the order of its images. */
const imageOrderStore = (itemType: ItemLinkType) => ({
  withOrder: (_imageId: number, change: ChangeOrder<number>, itemId: number) =>
    moveItemImage(itemLinkTargets.of(itemType)(itemId), change),
});

/** The row path of one kind of record's ordered images. */
type ImageRowPath<Kind extends ItemLinkType> =
  (typeof IMAGE_ORDERS)[Kind]["rowPath"];

/** The routes that move one image of a record before or after another. The
 *  arrows and a drop use them. */
export const imageOrderRoutes = <Kind extends ItemLinkType>(
  kind: Kind,
): OrderedListRoutes<ImageRowPath<Kind>> =>
  orderedListRoutes<ImageRowPath<ItemLinkType>, IdRow, number>(
    IMAGE_ORDERS[kind],
    imageOrderStore(kind),
  );

const createItemImageHandlers = <T>(
  config: ItemImageConfig<T>,
): ItemImageHandlers => {
  const itemHandler = createEntityHandler<RouteParams, T>(({ id }) =>
    config.load(Number(id)),
  );
  const withItem = withStorageBackedItem(config);
  const itemAction =
    <Body>(
      action: (body: Body, item: T, itemId: number) => Promise<Response>,
    ) =>
    (body: Body, item: T, id: string | number | undefined): Promise<Response> =>
      withItem(item, Number(id), (loaded, itemId) =>
        action(body, loaded, itemId),
      );
  const setItem = itemAction(
    async (
      { form, session }: { form: FormParams; session: AuthSession },
      item: T,
      itemId: number,
    ) => {
      const selected = parseIdList(
        form,
        "imageIds",
        t("images.item.unavailable"),
      );
      if (!selected.ok)
        return redirect(config.path(itemId), selected.error, false);
      const saved = await chooseItemImages(
        itemLinkTargets.of(config.itemType)(itemId),
        selected.value,
        session.adminLevel,
      );
      if (!saved.ok) {
        return saved.error === "notFound"
          ? notFoundResponse()
          : redirect(
              config.path(itemId),
              t(
                saved.error === "unavailable"
                  ? "images.item.unavailable"
                  : saved.error,
              ),
              false,
            );
      }
      await logActivity(
        `Images updated for ${config.itemType} '${config.nameOf(item)}'`,
      );
      return redirect(config.path(itemId), t("images.item.saved"), true);
    },
  );
  const uploadItem = itemAction(
    async (formData: FormData, item: T, itemId: number) => {
      const itemPath = config.path(itemId);
      return withUploadedImage(
        formData,
        itemPath,
        async (image) => {
          await logActivity(
            `Image '${image.name}' uploaded for ${config.itemType} '${config.nameOf(
              item,
            )}'`,
          );
          return redirect(itemPath, t("images.item.uploaded"), true);
        },
        itemLinkTargets.of(config.itemType)(itemId),
      );
    },
  );
  const set = itemHandler(formGuard(config.formPolicy))(
    async (item, session, form, _request, { id }) =>
      setItem({ form, session }, item, id),
  );
  const { multipartPolicy } = config;
  const upload: RouteHandlerFn | null =
    multipartPolicy === null
      ? null
      : (request, { id }) =>
          withAuth(request, multipartPolicy, async (_session, formData) =>
            withEntity((item: T) => uploadItem(formData, item, id))(() =>
              config.load(Number(id)),
            ),
          );
  return { set, upload };
};

/** The record path that one kind of record's images sit under: its image
 *  row path up to the Images tail. */
const imageRecordPath = (itemType: ItemLinkType): string => {
  const { rowPath } = IMAGE_ORDERS[itemType];
  return rowPath.slice(0, rowPath.lastIndexOf(`/${IMAGE_TAILS.Images}/`));
};

/** One record's page with its id filled in. */
const filledPath = (pattern: string, id: number): string =>
  fillRoutePattern(pattern, () => id);

/**
 * The image routes of one kind of record: save the chosen images, upload
 * one, and move one. The paths sit under the record path of its ordered
 * images. Each write takes its roles from the admin surface. A write the
 * surface does not declare is not served.
 */
export const imagePanelRoutes = <T>(config: ImagePanelRecord<T>) => {
  const recordPath = imageRecordPath(config.itemType);
  const setPath = `${recordPath}/${IMAGE_TAILS.Images}`;
  const uploadRoute = adminDestinationAtOrNull(
    `${recordPath}/${IMAGE_TAILS.ImagesUpload}`,
  );
  const handlers = createItemImageHandlers({
    ...config,
    disabledPath: bindFirst(filledPath)(`${recordPath}/edit`),
    formPolicy: formPolicyFor(adminDestinationAt(setPath)),
    multipartPolicy:
      uploadRoute === null ? null : multipartPolicyFor(uploadRoute),
    path: bindFirst(filledPath)(setPath),
  });
  return {
    ...servedRoutes([
      ["POST", setPath, handlers.set],
      [
        "POST",
        uploadRoute === null ? null : uploadRoute.pattern,
        handlers.upload,
      ],
    ]),
    ...imageOrderRoutes(config.itemType),
  };
};
