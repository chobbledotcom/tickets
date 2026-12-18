// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Rich markdown editor: progressively enhances every markdown-authored
 * textarea. The textarea stays the real form control. Every rich edit is
 * serialized back into it and re-announced as an `input` event, so submission,
 * validation, the character counter, and the preview dialog keep working.
 *
 * A field whose stored markdown does not survive the round trip opens in raw
 * mode, so rich editing never silently rewrites it. A blocked required-field
 * submit reveals the textarea, because the browser's validation UI needs a
 * focusable control to point at.
 */

import { EditorView } from "prosemirror-view";
import { stateCell } from "#shared/fp-cells.ts";
import {
  createButton,
  createElement,
  setValueAndNotify,
} from "#src/ui/client/dom.ts";
import { createBookingToolbarItem } from "./markdown-editor-bookings.ts";
import { createMediaEmbedToolbarItem } from "./markdown-editor-embeds.ts";
import { createImageToolbarItem } from "./markdown-editor-images.ts";
import {
  createEditorState,
  roundTripsCleanly,
  serializeMarkdown,
} from "./markdown-editor-setup.ts";
import { createToolbar } from "./markdown-editor-toolbar.ts";

/** Applied to whichever of the textarea / rich editor is inactive. */
const HIDDEN_CLASS = "md-editor-hidden";

type EditorMode = "rich" | "raw";

/** Toggle-button label naming the mode a click switches to. */
const TOGGLE_LABELS: Record<EditorMode, string> = {
  raw: "Edit visually",
  rich: "Edit markdown",
};

interface MarkdownEditorHandle {
  setMode: (mode: EditorMode) => void;
  view: EditorView;
}

/** Mount a rich editor over one markdown textarea. */
export const enhanceMarkdownTextarea = (
  textarea: HTMLTextAreaElement,
): MarkdownEditorHandle => {
  const mount = createElement("div", { className: "md-editor" });
  textarea.after(mount);

  // The field's markdown maxlength (−1 when unset). Rich-mode typing edits the
  // ProseMirror document instead of the textarea, bypassing browser maxlength.
  // This enforces the limit against serialized markdown, matching the server.
  const maxLength = textarea.maxLength;

  const imageItem = createImageToolbarItem();
  const bookingItem = createBookingToolbarItem();
  const mediaEmbedItem = createMediaEmbedToolbarItem();
  const labelledBy = textarea.getAttribute("aria-labelledby");
  const view: EditorView = new EditorView(mount, {
    attributes: labelledBy
      ? {
          "aria-labelledby": labelledBy,
          "aria-multiline": "true",
          role: "textbox",
        }
      : {},
    dispatchTransaction: (tr) => {
      const nextMarkdown = tr.docChanged ? serializeMarkdown(tr.doc) : null;
      // Reject edits that push stored markdown past the limit, but only when
      // they grow the text. Deletions that stay over the limit remain allowed
      // so an over-long field can always be trimmed down.
      if (
        nextMarkdown !== null &&
        maxLength > 0 &&
        nextMarkdown.length > maxLength &&
        nextMarkdown.length > textarea.value.length
      ) {
        return;
      }
      view.updateState(view.state.apply(tr));
      toolbar.update(view.state);
      if (nextMarkdown === null) return;
      // Keep the textarea current on every doc change (not just on submit) so
      // everything reading it — char counter, preview, unload warnings — sees
      // live content. The input event is what the char counter listens for.
      setValueAndNotify(textarea, nextMarkdown);
    },
    plugins: [imageItem.plugin, bookingItem.plugin, mediaEmbedItem.plugin],
    state: createEditorState(textarea.value),
  });

  const toolbar = createToolbar(view);
  mount.prepend(toolbar.dom);
  toolbar.dom.append(
    imageItem.element,
    bookingItem.element,
    mediaEmbedItem.element,
  );
  // The toolbar's initial highlight is set by the setMode(mode) call below:
  // its rich branch refreshes the toolbar, and a raw start keeps it hidden.

  const toggle = createButton("md-preview-link md-editor-toggle");

  // Auto-engage rich mode only when stored markdown survives a parse-serialize
  // round trip. In rich mode the first edit rewrites the textarea from the
  // document. That normalizes or drops unsupported syntax, for example GFM
  // tables. Content with unsupported syntax opens raw, so switching to rich
  // stays an explicit toggle click.
  const mode = stateCell<EditorMode>(
    roundTripsCleanly(textarea.value) ? "rich" : "raw",
  );
  const setMode = (next: EditorMode): void => {
    mode.write(next);
    const raw = next === "raw";
    textarea.classList.toggle(HIDDEN_CLASS, !raw);
    mount.classList.toggle(HIDDEN_CLASS, raw);
    toggle.textContent = TOGGLE_LABELS[next];
    // Raw-mode edits happen directly in the textarea, so entering rich mode
    // rebuilds the document from the textarea's current markdown.
    if (!raw) {
      view.updateState(createEditorState(textarea.value));
      toolbar.update(view.state);
    }
  };
  setMode(mode.get());

  toggle.addEventListener("click", () =>
    setMode(mode.get() === "rich" ? "raw" : "rich"),
  );
  // A required-but-empty textarea blocks submit while hidden, where the
  // browser cannot focus it to show why — reveal it when that happens.
  textarea.addEventListener("invalid", () => setMode("raw"));

  // The mount sits right after the textarea, so its next sibling is the footer
  // strip when the preview module renders one. Place the toggle beside the
  // preview link there, or directly after the editor.
  const next = mount.nextElementSibling;
  if (next?.classList.contains("md-editor-footer")) {
    next.prepend(toggle);
  } else {
    mount.after(toggle);
  }

  return { setMode, view };
};
