// effects: pure
/**
 * The image upload fields, and the image picker template that renders them.
 * The images area renders the same fields. The admin shell renders the picker
 * once on each admin page as an inert `<template>`. The markdown editor and
 * the new-listing Images field clone it and show it in the shared admin modal.
 * The modal supplies the title bar and the close control. The title is the
 * words that bar shows. The notes after the picker are the copy that its grid
 * shows in place of thumbnails.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { Field } from "#shared/forms/field.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import { IMAGE_UPLOAD_ACCEPT } from "#shared/images/formats.ts";
import {
  IMAGE_PICKER_ID,
  PICKER_NOTES,
  PICKER_TITLE_COPY,
  type PickerNote,
} from "#shared/images/picker.ts";
import { IMAGE_FIELDS } from "#shared/records/image-fields.ts";
import type { FormField } from "#shared/rest/field-specs.ts";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { fieldsToBoxes } from "#templates/fields/record-fields.ts";

const PICKER_IMAGE_FIELDS: readonly FormField[] = IMAGE_FIELDS.map((field) =>
  field.key === "altText" ? { ...field, multiline: true as const } : field,
);

/** The name and alt text that every image form edits. */
export const imageFields = (): readonly Field[] => fieldsToBoxes(IMAGE_FIELDS);

/** The picker's alt text box is a textarea, because it can run past one line. */
const pickerFields = (): readonly Field[] => fieldsToBoxes(PICKER_IMAGE_FIELDS);

// No `required`: file inputs never render the attribute (renderFieldInput
// omits it) and the upload POST checks the file's presence itself.
const imageUploadField = (): Field => ({
  accept: IMAGE_UPLOAD_ACCEPT,
  label: t("images.field.file"),
  name: "image",
  type: "file",
});

/** The fields that an image upload carries. */
export const imageUploadFields = (): Field[] => [
  ...imageFields(),
  imageUploadField(),
];

/** The fields the picker's upload form carries. */
const pickerUploadFields = (): Field[] => [
  ...pickerFields(),
  imageUploadField(),
];

/** One note for each picker state. A missing state fails to compile. */
export const PickerNotes = <Note extends string>({
  className,
  copy,
  order,
}: {
  className: string;
  copy: Record<Note, string>;
  order: readonly Note[];
}): JSX.Element => (
  <>
    {order.map((note) => (
      <p class={className} data-note={note}>
        {copy[note]}
      </p>
    ))}
  </>
);

/** The upload fields, always empty. The page around the picker can carry a
 * failed form's saved values, and `renderFields` fills fields from them. */
const EmptyUploadFields = (): JSX.Element => (
  <>
    {pickerUploadFields().map((field) => (
      <Raw html={renderField(field)} />
    ))}
  </>
);

/** Inert `<template>` wrapper shared by every admin modal picker. */
export const PickerTemplate = ({
  bodyClass,
  children,
  heading,
  id,
  titleCopy,
}: {
  readonly bodyClass?: string;
  readonly children?: Child;
  readonly heading: string;
  readonly id: string;
  readonly titleCopy: string;
}): JSX.Element => (
  <template id={id}>
    <span data-copy={titleCopy}>{heading}</span>
    {bodyClass ? <div class={bodyClass}>{children}</div> : children}
  </template>
);

export const ImagePickerTemplate = (): JSX.Element => (
  <PickerTemplate
    heading={t("images.picker.heading")}
    id={IMAGE_PICKER_ID}
    titleCopy={PICKER_TITLE_COPY}
  >
    <div class="md-image-picker">
      <div class="md-image-columns">
        <AdminPostForm
          action="/admin/images"
          class="md-image-upload"
          enctype="multipart/form-data"
          legend={t("images.item.upload_new")}
        >
          <EmptyUploadFields />
          <button type="submit">{t("images.item.upload_submit")}</button>
        </AdminPostForm>
        <div class="md-image-selection">
          <div class="md-image-grid"></div>
          <button class="md-image-confirm" hidden type="button">
            {t("images.picker.add")}
          </button>
        </div>
      </div>
    </div>
    <PickerNotes<PickerNote>
      className="md-image-note"
      copy={{
        empty: t("images.empty"),
        loadFailed: t("images.picker.load_failed"),
        loading: t("images.picker.loading"),
        uploadFailed: t("images.picker.upload_failed"),
      }}
      order={PICKER_NOTES}
    />
  </PickerTemplate>
);
