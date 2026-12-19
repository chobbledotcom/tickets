/**
 * Admin image library templates.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { adminDestinationAllowed, adminPath } from "#shared/admin-surface.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { renderFields } from "#shared/forms/rendering.tsx";
import { idSet } from "#shared/fp-records.ts";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import { LAZY_THUMBNAIL_FROM } from "#shared/images/picker.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { imageRecord } from "#shared/records/images.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type {
  ReorderColumnOptions,
  TableColumn,
} from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import {
  type FlashPageRenderer,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  imageFields,
  imageUploadFields,
} from "#templates/admin/image-picker.tsx";
import {
  type AdminResourcePages,
  catalogParagraph,
  defineRecordPages,
  destinationNameColumn,
} from "#templates/admin/resource-pages.tsx";
import {
  ActionButton,
  type IconName,
  SaveChangesButton,
} from "#templates/components/actions.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import {
  AdminPostForm,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import {
  ItemLinkCheckboxes,
  type ItemLinks,
  itemLinkGridLabels,
} from "#templates/components/item-link-checkboxes.tsx";
import { SurfaceLink } from "#templates/components/surface-link.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { AdminSession, Image } from "#types";

export type ItemImagePanelProps = {
  action: string;
  /** The drag handle and arrows of the record's ordered images. */
  reorder: ReorderColumnOptions<Image>;
  surface: AdminSurfaceContext;
  uploadAction: string;
  linkedImages: Image[];
  allImages: Image[];
  error?: string | undefined;
};

const imageValue = (image?: Image): Record<string, string | number | null> => ({
  altText: image?.altText ?? "",
  name: image?.name ?? "",
});

/** One image thumbnail. `position` is its zero-based place among the page's
 *  thumbnails, so the count carries across the collections one page renders. */
const thumbnail = (image: Image, position: number): JSX.Element => (
  <img
    alt={image.altText || image.name}
    class="image-library-thumb"
    loading={position >= LAZY_THUMBNAIL_FROM ? "lazy" : undefined}
    src={getImageProxyUrl(image.filenameThumb)}
  />
);

const imageColumns = (
  surface: AdminSurfaceContext,
): readonly TableColumn<Image>[] => [
  translatedTableColumn(
    "images.column.thumbnail",
    (image, _context, position) => thumbnail(image, position),
  ),
  destinationNameColumn("imageEdit", surface),
  translatedTableColumn("images.field.alt_text", (image) => image.altText),
];

/** One library grid item: the name and thumbnail as one real link, then the
 *  alt text in a box that scrolls rather than growing. Read-only sessions get
 *  the same item without the link, because the edit page refuses them. */
const imageGridItem = (
  image: Image,
  position: number,
  surface: AdminSurfaceContext,
): JSX.Element => {
  const name = <h2 class="image-library-name">{image.name}</h2>;
  if (image.deletePending) {
    return (
      <li class="image-library-item">
        {name}
        <p>{t("images.delete.pending")}</p>
        <SurfaceLink
          fallback="hide"
          params={{ id: image.id }}
          route="imageDelete"
          surface={surface}
        >
          {t("images.delete.retry")}
        </SurfaceLink>
      </li>
    );
  }

  const picture = thumbnail(image, position);
  return (
    <li class="image-library-item">
      {adminDestinationAllowed("imageEdit", surface) ? (
        <a
          class="image-library-open"
          data-image-edit-id={String(image.id)}
          data-image-edit-name={image.name}
          href={adminPath("imageEdit", { id: image.id })}
        >
          {name}
          {picture}
        </a>
      ) : (
        <>
          {name}
          {picture}
        </>
      )}
      {image.altText === "" ? null : (
        <p class="image-library-alt" tabindex="0">
          {image.altText}
        </p>
      )}
    </li>
  );
};

/** The library uses the shared modal shell for image edits. */
const imageGrid = (
  images: readonly Image[],
  surface: AdminSurfaceContext,
): JSX.Element => (
  <ul
    class="image-library-grid"
    data-image-library
    data-modal-loading={t("images.edit.loading")}
  >
    {images.map((image, position) => imageGridItem(image, position, surface))}
  </ul>
);

/** Show the "no images" note when the list is empty, otherwise render it. */
const imagesOrEmpty = (
  images: readonly Image[],
  renderList: () => JSX.Element,
): JSX.Element =>
  images.length === 0 ? <p>{t("images.empty")}</p> : renderList();

/* jscpd:ignore-start -- distinct single-tag JSX helper coincidence */
const storageDisabledNotice = (): JSX.Element => (
  <p class="notice">{t("images.storage_off")}</p>
);
/* jscpd:ignore-end */

const imageUploadForm = (
  action: string,
  icon: IconName,
  label: string,
): JSX.Element => (
  <AdminSaveForm
    action={action}
    enctype="multipart/form-data"
    legend={t("images.item.upload_new")}
    submitIcon={icon}
    submitLabel={label}
  >
    <Raw html={renderFields(imageUploadFields(), imageValue())} />
  </AdminSaveForm>
);

/** The image library list. The section sub-nav holds the Add link. Build it
 *  for each render, because file storage can be off. */
export const getImagePages = (): Pick<AdminResourcePages<Image>, "listPage"> =>
  defineRecordPages(imageRecord, {
    list: {
      empty: catalogParagraph("images.empty"),
      guide: true,
      render: imageGrid,
      ...(isStorageEnabled() ? {} : { unavailable: storageDisabledNotice() }),
    },
  });

export const adminImageNewPage: FlashPageRenderer = (session, error, success) =>
  renderAdminPageSpec({
    body: (surface) =>
      surface.features.storage
        ? imageUploadForm("/admin/images", "save", t("images.new.submit"))
        : storageDisabledNotice(),
    flash: { error, success },
    route: "images",
    session,
    title: t("images.new.heading"),
  });

/** Everything the image edit form needs, whichever presentation shows it. */
export type ImageEditContent = ItemLinks & {
  image: Image;
};

/** The image's own delete action. A read-only session gets none, because the
 *  delete route refuses it. */
const imageDeleteZone = (image: Image): JSX.Element => (
  <div class="prose">
    <h2>{t("entity.danger_zone")}</h2>
    <p>
      <ActionButton
        href={`/admin/images/${image.id}/delete`}
        icon="trash-2"
        variant="secondary"
      >
        {t("images.delete.link")}
      </ActionButton>
    </p>
  </div>
);

/** The image edit form. The full page and the modal both render this body, so
 *  their fields and their action URL cannot drift apart. */
export const imageEditBody = ({
  image,
  options,
  selected,
}: ImageEditContent): JSX.Element => (
  <>
    <div class="image-library-preview">{thumbnail(image, 0)}</div>
    <AdminPostForm
      action={adminPath("imageEdit", { id: image.id })}
      layout="sections"
    >
      <AdminFieldset legend={t("images.edit.heading", { name: image.name })}>
        <Raw html={renderFields(imageFields(), imageValue(image))} />
      </AdminFieldset>
      <ItemLinkCheckboxes
        empty={t("images.linked_items.empty")}
        grid={itemLinkGridLabels(
          "images.linked_items.heading",
          "images.linked_items.count",
        )}
        links={{ options, selected }}
        name="imageItems"
      />
      {SaveChangesButton()}
    </AdminPostForm>
    {isReadOnly() ? null : imageDeleteZone(image)}
  </>
);

/** What the full edit page shows: the form body, the viewer, and any message
 *  from a rejected save. */
export type ImageEditPageProps = ImageEditContent & {
  session: AdminSession;
  error?: string | undefined;
};

export const adminImageEditPage = ({
  session,
  error,
  ...content
}: ImageEditPageProps): string =>
  renderAdminPageSpec({
    body: imageEditBody(content),
    flash: { error },
    route: "images",
    session,
    title: t("images.edit.heading", { name: content.image.name }),
  });

export const adminImageDeletePage = recordDeletePage<Image>("imageDelete", {
  name: recordName,
});

const itemImageCheckboxes = (
  images: readonly Image[],
  selectedIds: ReadonlySet<number>,
  startPosition: number,
): JSX.Element => (
  <div class="checkboxes image-picker-checkboxes">
    {images.map((image, index) => (
      <label>
        <input
          checked={selectedIds.has(image.id)}
          name="imageIds"
          type="checkbox"
          value={String(image.id)}
        />
        {thumbnail(image, startPosition + index)}
        <span>{image.name}</span>
      </label>
    ))}
  </div>
);

const itemImageOptions = (
  allImages: readonly Image[],
  linkedImages: readonly Image[],
): Image[] => {
  const linkedIds = idSet(linkedImages);
  return [
    ...linkedImages,
    ...allImages.filter((image) => !linkedIds.has(image.id)),
  ];
};

export const ItemImagesPanel = ({
  action,
  uploadAction,
  linkedImages,
  allImages,
  error,
  reorder,
  surface,
}: ItemImagePanelProps): JSX.Element => {
  if (!surface.features.storage) {
    return (
      <>
        <Flash error={error} />
        {storageDisabledNotice()}
      </>
    );
  }
  const selectedIds = idSet(linkedImages);
  return (
    <>
      <Flash error={error} />
      <h2>{t("images.item.current")}</h2>
      {linkedImages.length === 0 ? (
        <p>{t("images.item.none")}</p>
      ) : (
        renderTable(defineTable(imageColumns(surface)), linkedImages, {
          reorder,
        })
      )}
      <AdminPostForm action={action} legend={t("images.item.select_existing")}>
        {imagesOrEmpty(allImages, () =>
          itemImageCheckboxes(
            itemImageOptions(allImages, linkedImages),
            selectedIds,
            linkedImages.length,
          ),
        )}
        {SaveChangesButton()}
      </AdminPostForm>
      {imageUploadForm(uploadAction, "plus", t("images.item.upload_submit"))}
    </>
  );
};
