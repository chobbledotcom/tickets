// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * The booking picker and node view for the markdown editor toolbar.
 *
 * The server renders `<template id="md-booking-picker">` on each admin page.
 * Clicking Booking clones that template into the shared admin modal. It loads
 * active listings and groups from `/admin/bookings/options` and inserts a
 * `booking_embed` node at the caret.
 */

import type { Node } from "prosemirror-model";
import type { EditorView, NodeView } from "prosemirror-view";
import * as v from "valibot";
import {
  BOOKING_PICKER_ID,
  BOOKING_PICKER_TITLE_COPY,
  type BookingOption,
  type BookingOptionKind,
  BookingOptionsReplySchema,
  type BookingPickerNote,
  bookingShortcode,
} from "#shared/booking-embed.ts";
import { makeCounter } from "#shared/counter.ts";
import { stateCell } from "#shared/fp-cells.ts";
import {
  createPickerToolbarItem,
  openModalPickerLoad,
  type PickerToolbarItem,
} from "#src/ui/client/admin/markdown-editor-toolbar.ts";
import {
  closeAdminModal,
  isAdminModalOpen,
  openAdminModal,
} from "#src/ui/client/admin/modal.ts";
import {
  cloneContent,
  createButton,
  createElement,
  requiredChild,
} from "#src/ui/client/dom.ts";
import { createOptionLibrary, type OptionLibrary } from "./image-options.ts";
import { templateById } from "./image-picker-template.ts";
import { markdownNodes } from "./markdown-editor-setup.ts";

const pickerCount = makeCounter(1);

interface BookingPicker {
  editor: () => EditorView;
  key: string;
  library: OptionLibrary<BookingOption>;
  list: HTMLElement;
  root: HTMLElement;
  template: HTMLTemplateElement;
}

const bookingNoteFrom = (
  template: HTMLTemplateElement,
  note: BookingPickerNote,
): HTMLElement =>
  cloneContent(
    requiredChild<HTMLElement>(template.content, `[data-note="${note}"]`),
  );

const kindLabelFrom = (
  template: HTMLTemplateElement,
  kind: BookingOptionKind,
): string =>
  requiredChild<HTMLElement>(template.content, `[data-kind="${kind}"]`)
    .textContent;

const cloneBookingPicker = (
  template: HTMLTemplateElement,
  editor: () => EditorView,
  library: OptionLibrary<BookingOption>,
): BookingPicker => {
  const root = cloneContent(
    requiredChild<HTMLElement>(template.content, ".md-booking-picker"),
  );
  return {
    editor,
    key: `booking-picker:${pickerCount.next()}`,
    library,
    list: requiredChild<HTMLElement>(root, ".md-booking-list"),
    root,
    template,
  };
};

const insertBookingEmbed = (view: EditorView, slug: string): void => {
  const node = markdownNodes.booking_embed.create({ slug });
  view.dispatch(view.state.tr.replaceSelectionWith(node).scrollIntoView());
};

const chooseBooking = (picker: BookingPicker, option: BookingOption): void => {
  if (!picker.editor().isDestroyed) {
    insertBookingEmbed(picker.editor(), option.slug);
  }
  closeAdminModal(picker.key);
};

const bookingOptionButton = (
  picker: BookingPicker,
  option: BookingOption,
): HTMLButtonElement => {
  const button = createButton("md-booking-option");
  const title = createElement("span", {
    className: "md-booking-option-name",
    textContent: option.name,
  });
  const meta = createElement("span", {
    className: "md-booking-option-meta",
    textContent: `${kindLabelFrom(picker.template, option.kind)} · ${bookingShortcode(option.slug)}`,
  });
  button.append(title, meta);
  button.addEventListener("click", () => chooseBooking(picker, option));
  return button;
};

const optionNodesFor = (
  picker: BookingPicker,
  options: readonly BookingOption[] | null,
): HTMLElement[] => {
  if (options === null) return [bookingNoteFrom(picker.template, "loadFailed")];
  if (options.length === 0) return [bookingNoteFrom(picker.template, "empty")];
  return options.map((option) => bookingOptionButton(picker, option));
};

const showBookingPicker = (
  picker: BookingPicker,
  onClose: () => void,
): boolean => {
  const heading = requiredChild<HTMLElement>(
    picker.template.content,
    `[data-copy="${BOOKING_PICKER_TITLE_COPY}"]`,
  ).textContent;
  const alreadyOpen = isAdminModalOpen(picker.key);
  openAdminModal(
    { collapsedTitle: heading, key: picker.key, onClose, title: heading },
    picker.root,
  );
  return !alreadyOpen;
};

const openBookingPicker = (picker: BookingPicker): Promise<void> =>
  openModalPickerLoad(picker, {
    onLoaded: (options) =>
      picker.list.replaceChildren(...optionNodesFor(picker, options)),
    onLoading: () =>
      picker.list.replaceChildren(bookingNoteFrom(picker.template, "loading")),
    show: (onClose) => showBookingPicker(picker, onClose),
  });

const renderEmbedCard = async (
  dom: HTMLElement,
  shown: ReturnType<typeof stateCell<Node>>,
  library: OptionLibrary<BookingOption>,
  node: Node,
): Promise<void> => {
  shown.write(node);
  const slug = String(node.attrs.slug);
  dom.setAttribute("data-booking-embed", slug);
  const code = createElement("code", { textContent: bookingShortcode(slug) });
  const label = createElement("strong", { textContent: slug });
  dom.replaceChildren(label, code);
  const options = await library.load().catch(() => null);
  if (shown.get() !== node || options === null) return;
  const matched = options.find((option) => option.slug === slug);
  if (matched) label.textContent = matched.name;
};

const bookingEmbedNodeView =
  (library: OptionLibrary<BookingOption>) =>
  (node: Node): NodeView => {
    const dom = createElement("div", {
      className: "md-booking-embed",
      contentEditable: "false",
    });
    const shown = stateCell(node);
    void renderEmbedCard(dom, shown, library, node);
    return {
      dom,
      update: (next) => {
        void renderEmbedCard(dom, shown, library, next);
        return true;
      },
    };
  };

/** Build the toolbar's booking control: the button, modal picker, and node view. */
export const createBookingToolbarItem = (): PickerToolbarItem => {
  const library = createOptionLibrary({
    label: "booking options",
    parse: (data) => v.parse(BookingOptionsReplySchema, data).bookings,
    url: "/admin/bookings/options",
  });
  return createPickerToolbarItem({
    className: "md-toolbar-button md-toolbar-booking",
    label: "Insert booking form",
    nodeViews: { booking_embed: bookingEmbedNodeView(library) },
    template: templateById(BOOKING_PICKER_ID),
    text: "Booking",
    wire: (template, editor, button) => {
      const picker = cloneBookingPicker(template, editor, library);
      button.addEventListener("click", () => void openBookingPicker(picker));
    },
  });
};
