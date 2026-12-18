// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * The image picker for the markdown editor toolbar. The server renders the
 * picker's markup on each admin page with image storage, as a `<template>`.
 * Each editor clones it and shows it in the shared admin modal. The picker
 * fills its grid from the image library and uploads new images. It inserts the
 * short-form reference (`![Alt](img#id)`) at the caret. The server translates
 * img#id to the real image URL at render time, so the editor stores the stable
 * short form.
 */

import type { EditorView } from "prosemirror-view";
import type { ImageChoice } from "#shared/images/picker.ts";
import { shortFormImageAddress } from "#shared/images/short-form.ts";
import { imageNodeView } from "#src/ui/client/admin/markdown-editor-image-view.ts";
import { markdownNodes } from "#src/ui/client/admin/markdown-editor-setup.ts";
import {
  createPickerToolbarItem,
  openModalPickerLoad,
  type PickerToolbarItem,
} from "#src/ui/client/admin/markdown-editor-toolbar.ts";
import { closeAdminModal } from "#src/ui/client/admin/modal.ts";
import { createImageLibrary, type ImageLibrary } from "./image-options.ts";
import {
  clonePicker,
  fillGrid,
  imageOptionNodes,
  noteFrom,
  optionButton,
  type PickerParts,
  pickerTemplateOrNull,
  showPicker,
  wireUploadForm,
} from "./image-picker-template.ts";

/** One editor's picker: the cloned picker's parts and the library its grid
 *  shows. */
interface Picker extends PickerParts {
  editor: () => EditorView;
  library: ImageLibrary;
}

/** Inserts the short-form image reference at the caret. */
const insertImageRef = (view: EditorView, choice: ImageChoice): void => {
  view.dispatch(
    view.state.tr
      .replaceSelectionWith(
        markdownNodes.image.create({
          alt: choice.name,
          src: shortFormImageAddress(choice.id),
        }),
      )
      .scrollIntoView(),
  );
};

/** The window's close gives the caret back to the editor. */
const chooseImage = (picker: Picker, choice: ImageChoice): void => {
  if (!picker.editor().isDestroyed) insertImageRef(picker.editor(), choice);
  closeAdminModal(picker.key);
};

/** The page renders the picker only with image storage, so a library that
 *  cannot load is a real failure. Show a note and let the operator retry. */
const openPicker = (picker: Picker): Promise<void> =>
  openModalPickerLoad(picker, {
    onLoaded: (options) =>
      fillGrid(
        picker.grid,
        "ready",
        options === null
          ? [noteFrom(picker.template, "loadFailed")]
          : imageOptionNodes(picker.template, options, (option, index) =>
              optionButton(option, index, () => chooseImage(picker, option)),
            ),
      ),
    onLoading: () =>
      fillGrid(picker.grid, "loading", [noteFrom(picker.template, "loading")]),
    show: (onClose) => showPicker(picker, onClose),
  });

const wirePicker = (picker: Picker, button: HTMLButtonElement): void => {
  wireUploadForm(picker, (choice) => chooseImage(picker, choice));
  button.addEventListener("click", () => void openPicker(picker));
};

/** Build the toolbar's image control: the button and its picker. The picker's
 *  window belongs to the page, so the plugin-view recreations that the
 *  rich/raw toggle's state rebuild causes leave it open. */
export const createImageToolbarItem = (): PickerToolbarItem => {
  const library = createImageLibrary();
  return createPickerToolbarItem({
    className: "md-toolbar-button md-toolbar-image",
    label: "Insert image",
    nodeViews: { image: imageNodeView(library) },
    template: pickerTemplateOrNull(),
    text: "Image",
    wire: (template, editor, button) =>
      wirePicker({ ...clonePicker(template), editor, library }, button),
  });
};
