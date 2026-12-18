// effects: pure
/// <reference lib="dom" />
/**
 * Toolbar for the rich markdown editor. Shows a row of formatting buttons
 * (bold, italic, link, heading, bulleted/numbered list, quote) above the
 * editing surface. Formatting stays discoverable without knowing keyboard
 * shortcuts or markdown syntax.
 *
 * Modeled as a typed `TOOLBAR_ITEMS` list folded into buttons. Each item
 * carries its ProseMirror command and an `isActive` predicate for button
 * highlighting at the cursor. Adding a control is a data edit, not new
 * wiring. The active state refreshes on every transaction via the editor's
 * dispatch handler.
 */

import { setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import type { MarkType, NodeType } from "prosemirror-model";
import { wrapInList } from "prosemirror-schema-list";
import { type Command, type EditorState, Plugin } from "prosemirror-state";
import type { EditorView, NodeViewConstructor } from "prosemirror-view";
import { range } from "#fp";
import { stateCell } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
import { isAdminModalOpen } from "#src/ui/client/admin/modal.ts";
import {
  createElement,
  labeledButton,
  setDomProps,
} from "#src/ui/client/dom.ts";
import { markdownMarks, markdownNodes } from "./markdown-editor-setup.ts";

/** True when `type` is active across the selection (or stored for an empty
 * selection, so a just-clicked Bold button lights up before typing). */
export const markActive = (state: EditorState, type: MarkType): boolean => {
  const { empty, $from, from, to } = state.selection;
  // isInSet returns the Mark or undefined, so coerce — not `!== null`, which
  // undefined always satisfies.
  return empty
    ? Boolean(type.isInSet(state.storedMarks || $from.marks()))
    : state.doc.rangeHasMark(from, to, type);
};

/** True when any ancestor of the selection head is a node of `type` — used for
 * list-membership and blockquote highlighting. */
const inAncestor =
  (type: NodeType) =>
  (state: EditorState): boolean => {
    const { $from } = state.selection;
    return range(1, $from.depth + 1).some(
      (depth) => $from.node(depth).type === type,
    );
  };

/** True when the selection's textblock is a heading of `level`. */
const headingActive =
  (level: number) =>
  (state: EditorState): boolean => {
    const parent = state.selection.$from.parent;
    return (
      parent.type === markdownNodes.heading && parent.attrs.level === level
    );
  };

/** Run a plain command against the view, then return focus to the editor. */
const runCommand =
  (command: Command) =>
  (view: EditorView): void => {
    command(view.state, view.dispatch, view);
    view.focus();
  };

/** Toggle a heading of `level`: set it, or drop back to a paragraph when the
 * block already is that heading. */
const toggleHeading =
  (level: number) =>
  (view: EditorView): void => {
    const command = headingActive(level)(view.state)
      ? setBlockType(markdownNodes.paragraph)
      : setBlockType(markdownNodes.heading, { level });
    runCommand(command)(view);
  };

/** Toggle a link: strip an existing one, else prompt for a URL and apply it. */
const toggleLink = (view: EditorView): void => {
  const type = markdownMarks.link;
  if (markActive(view.state, type)) {
    toggleMark(type)(view.state, view.dispatch);
  } else {
    const href = window.prompt("Link URL");
    if (href) toggleMark(type, { href })(view.state, view.dispatch);
  }
  view.focus();
};

export interface ToolbarItem {
  /** Whether the button is highlighted for the given state. */
  isActive: (state: EditorState) => boolean;
  /** Stable identifier, also the button's `md-toolbar-<key>` modifier class. */
  key: string;
  /** Accessible name (title + aria-label). */
  label: string;
  /** Invoked on click. */
  run: (view: EditorView) => void;
  /** Visible button text. */
  text: string;
}

/* jscpd:ignore-start -- static markdown toolbar button definitions, not code */
export const TOOLBAR_ITEMS: ToolbarItem[] = [
  {
    isActive: (state) => markActive(state, markdownMarks.strong),
    key: "bold",
    label: "Bold",
    run: runCommand(toggleMark(markdownMarks.strong)),
    text: "B",
  },
  {
    isActive: (state) => markActive(state, markdownMarks.em),
    key: "italic",
    label: "Italic",
    run: runCommand(toggleMark(markdownMarks.em)),
    text: "I",
  },
  {
    isActive: (state) => markActive(state, markdownMarks.link),
    key: "link",
    label: "Link",
    run: toggleLink,
    text: "Link",
  },
  {
    isActive: headingActive(2),
    key: "heading",
    label: "Heading",
    run: toggleHeading(2),
    text: "H2",
  },
  {
    isActive: inAncestor(markdownNodes.bullet_list),
    key: "bullet",
    label: "Bulleted list",
    run: runCommand(wrapInList(markdownNodes.bullet_list, { tight: true })),
    text: "• List",
  },
  {
    isActive: inAncestor(markdownNodes.ordered_list),
    key: "ordered",
    label: "Numbered list",
    run: runCommand(wrapInList(markdownNodes.ordered_list, { tight: true })),
    text: "1. List",
  },
  {
    isActive: inAncestor(markdownNodes.blockquote),
    key: "quote",
    label: "Quote",
    run: runCommand(wrapIn(markdownNodes.blockquote)),
    text: "Quote",
  },
];
/* jscpd:ignore-end */

/** Class toggled on a button whose formatting is active at the cursor. */
const ACTIVE_CLASS = "md-toolbar-button-active";

export interface Toolbar {
  dom: HTMLElement;
  /** Refresh every button's active highlight for the given state. */
  update: (state: EditorState) => void;
}

/** Prevents default on mousedown so clicking the button keeps focus and
 * selection in the editor until the command runs. */
export const createToolbarButton = (
  className: string,
  text: string,
  label: string,
): HTMLButtonElement => {
  const button = setDomProps(labeledButton(text, className), { title: label });
  button.setAttribute("aria-label", label);
  button.addEventListener("mousedown", (event) => event.preventDefault());
  return button;
};

/** Build the toolbar DOM for one editor view. */
export const createToolbar = (view: EditorView): Toolbar => {
  const dom = createElement("div", { className: "md-toolbar" });
  const buttons = TOOLBAR_ITEMS.map((item) => {
    const button = createToolbarButton(
      `md-toolbar-button md-toolbar-${item.key}`,
      item.text,
      item.label,
    );
    button.addEventListener("click", () => item.run(view));
    dom.appendChild(button);
    return { button, item };
  });
  return {
    dom,
    update: (state) => {
      for (const { button, item } of buttons) {
        button.classList.toggle(ACTIVE_CLASS, item.isActive(state));
      }
    },
  };
};

/** One picker control for the toolbar row and its companion ProseMirror plugin. */
export interface PickerToolbarItem {
  element: HTMLElement;
  plugin: Plugin;
}

/** Shared shell for modal-backed toolbar controls (image and booking pickers).
 *  It creates the dialog button and hides it when its template is absent. It
 *  also binds the live EditorView through a Plugin and mounts its node views. */
export const createPickerToolbarItem = (config: {
  className: string;
  label: string;
  nodeViews: Record<string, NodeViewConstructor>;
  template: HTMLTemplateElement | null;
  text: string;
  wire: (
    template: HTMLTemplateElement,
    editor: () => EditorView,
    button: HTMLButtonElement,
  ) => void;
}): PickerToolbarItem => {
  const button = createToolbarButton(
    config.className,
    config.text,
    config.label,
  );
  button.setAttribute("aria-haspopup", "dialog");
  const view = stateCell<EditorView | null>(null);
  const editor = () => requireValue(view.get(), "editor view");
  button.hidden = config.template === null;
  if (config.template !== null) {
    config.wire(config.template, editor, button);
  }
  const plugin = new Plugin({
    props: { nodeViews: config.nodeViews },
    view: (editorView) => {
      view.write(editorView);
      return {};
    },
  });
  return { element: button, plugin };
};

/** Replace the current editor selection with one block atom node. */
export const insertBlockAtom = (
  view: EditorView,
  type: NodeType,
  attrs: Record<string, string>,
): void => {
  view.dispatch(
    view.state.tr.replaceSelectionWith(type.create(attrs)).scrollIntoView(),
  );
};

/** Run an async picker load while its modal stays open, guarding against a
 *  destroyed editor or a modal closed before the fetch settles. */
export const openModalPickerLoad = async <T>(
  picker: {
    editor: () => EditorView;
    key: string;
    library: { load: () => Promise<T[]> };
  },
  callbacks: {
    onLoaded: (options: T[] | null) => void;
    onLoading: () => void;
    show: (onClose: () => void) => boolean;
  },
): Promise<void> => {
  if (picker.editor().isDestroyed) return;
  if (!callbacks.show(() => picker.editor().focus())) return;
  callbacks.onLoading();
  const options = await picker.library.load().catch(() => null);
  if (!isAdminModalOpen(picker.key)) return;
  callbacks.onLoaded(options);
};
