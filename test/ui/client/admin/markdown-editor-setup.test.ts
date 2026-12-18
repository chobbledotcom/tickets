/**
 * The markdown editor's document layer
 * (`src/ui/client/admin/markdown-editor-setup.ts`): parse/serialize
 * round-trips, the clean-round-trip predicate that decides the opening mode,
 * and the keymap commands, exercised directly against editor states.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { DOMParser, DOMSerializer } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import { range } from "#fp";
import {
  createEditorState,
  editorKeymap,
  markdownSchema,
  parseMarkdown,
  roundTripsCleanly,
  serializeMarkdown,
} from "#src/ui/client/admin/markdown-editor-setup.ts";
import { createDomInstaller } from "#test-utils/happy-dom.ts";

describe("markdown editor setup", () => {
  it("round-trips the promised formatting through parse and serialize", () => {
    const source =
      "# Title\n\nSome **bold** and *italic* with a [link](https://example.com).\n\n* one\n* two";
    expect(serializeMarkdown(parseMarkdown(source))).toBe(source);
  });

  it("keeps an intentionally loose list loose", () => {
    const source = "* one\n\n* two\n\n* three";
    expect(serializeMarkdown(parseMarkdown(source))).toBe(source);
  });

  it("keeps an intentionally loose nested list loose", () => {
    const source = "* parent\n  * child one\n\n  * child two";
    expect(serializeMarkdown(parseMarkdown(source))).toBe(source);
  });

  it("round-trips Liquid placeholders untouched", () => {
    const source = "Hi {{ attendee_name }}, see {{ listing_name }}.";
    expect(serializeMarkdown(parseMarkdown(source))).toBe(source);
  });

  it("serializes an empty document to an empty string", () => {
    expect(serializeMarkdown(parseMarkdown(""))).toBe("");
  });

  it("recognises markdown the editor can hold without rewriting", () => {
    expect(roundTripsCleanly("Some **bold** with a [link](/x)\n\n* one")).toBe(
      true,
    );
    expect(roundTripsCleanly("Hi {{ attendee_name }}")).toBe(true);
    expect(roundTripsCleanly("")).toBe(true);
  });

  it("recognises markdown a rich-mode edit would rewrite", () => {
    // A GFM table has no CommonMark schema node and collapses to a paragraph.
    expect(roundTripsCleanly("| a | b |\n|---|---|\n| 1 | 2 |")).toBe(false);
    // The serializer normalizes `- ` bullets to `* `.
    expect(roundTripsCleanly("- one\n- two")).toBe(false);
  });

  it("undo and redo walk the edit history", () => {
    const initial = createEditorState("hello");
    const edited = initial.apply(initial.tr.insertText("X", 1));
    expect(serializeMarkdown(edited.doc)).toBe("Xhello");

    let state = edited;
    const dispatch = (tr: Parameters<typeof state.apply>[0]): void => {
      state = state.apply(tr);
    };
    editorKeymap()["Mod-z"]!(state, dispatch);
    expect(serializeMarkdown(state.doc)).toBe("hello");
    editorKeymap()["Mod-y"]!(state, dispatch);
    expect(serializeMarkdown(state.doc)).toBe("Xhello");
    editorKeymap()["Mod-z"]!(state, dispatch);
    editorKeymap()["Shift-Mod-z"]!(state, dispatch);
    expect(serializeMarkdown(state.doc)).toBe("Xhello");
  });

  it("Mod-b bolds and Mod-i italicises the selection", () => {
    const initial = createEditorState("hello");
    let state = initial.apply(
      initial.tr.setSelection(TextSelection.create(initial.doc, 1, 6)),
    );
    const dispatch = (tr: Parameters<typeof state.apply>[0]): void => {
      state = state.apply(tr);
    };
    editorKeymap()["Mod-b"]!(state, dispatch);
    expect(serializeMarkdown(state.doc)).toBe("**hello**");
    editorKeymap()["Mod-i"]!(state, dispatch);
    expect(serializeMarkdown(state.doc)).toBe("***hello***");
  });

  it("Shift-Enter inserts a hard line break", () => {
    const initial = createEditorState("one two");
    let state = initial.apply(
      initial.tr.setSelection(TextSelection.create(initial.doc, 4, 5)),
    );
    editorKeymap()["Shift-Enter"]!(state, (tr) => {
      state = state.apply(tr);
    });
    expect(serializeMarkdown(state.doc)).toBe("one\\\ntwo");
  });

  it("Shift-Enter reports applicable without dispatching", () => {
    const state = createEditorState("one");
    expect(editorKeymap()["Shift-Enter"]!(state)).toBe(true);
    expect(serializeMarkdown(state.doc)).toBe("one");
  });

  it("Tab reports applicable without dispatching", () => {
    const initial = createEditorState("* one\n* two");
    const state = initial.apply(
      initial.tr.setSelection(TextSelection.create(initial.doc, 12)),
    );
    expect(editorKeymap().Tab!(state)).toBe(true);
    expect(state.doc.firstChild?.childCount).toBe(2);
  });

  it("Shift-Enter exits a code block instead of breaking inside it", () => {
    const initial = createEditorState("```\ncode\n```");
    let state = initial.apply(
      initial.tr.setSelection(TextSelection.create(initial.doc, 5)),
    );
    editorKeymap()["Shift-Enter"]!(state, (tr) => {
      state = state.apply(tr);
    });
    expect(state.doc.childCount).toBe(2);
    expect(state.doc.child(0).type.name).toBe("code_block");
    expect(state.doc.child(1).type.name).toBe("paragraph");
  });

  it("Enter splits a list item", () => {
    const initial = createEditorState("* one");
    let state = initial.apply(
      initial.tr.setSelection(TextSelection.create(initial.doc, 6)),
    );
    editorKeymap().Enter!(state, (tr) => {
      state = state.apply(tr);
    });
    expect(state.doc.firstChild?.childCount).toBe(2);
  });

  it("Tab nests a list item and Shift-Tab lifts it back", () => {
    const initial = createEditorState("* one\n* two");
    let state = initial.apply(
      initial.tr.setSelection(TextSelection.create(initial.doc, 12)),
    );
    const dispatch = (tr: Parameters<typeof state.apply>[0]): void => {
      state = state.apply(tr);
    };
    expect(state.doc.firstChild?.childCount).toBe(2);
    editorKeymap().Tab!(state, dispatch);
    expect(state.doc.firstChild?.childCount).toBe(1);
    editorKeymap()["Shift-Tab"]!(state, dispatch);
    expect(state.doc.firstChild?.childCount).toBe(2);
  });

  it("round-trips standalone [booking:slug] shortcodes as booking_embed nodes", () => {
    const source = "Intro\n\n[booking:summer-camp]\n\nOutro";
    const doc = parseMarkdown(source);
    expect(doc.childCount).toBe(3);
    expect(doc.child(1).type.name).toBe("booking_embed");
    expect(doc.child(1).attrs.slug).toBe("summer-camp");
    expect(serializeMarkdown(doc)).toBe(source);
    expect(roundTripsCleanly(source)).toBe(true);
    expect(roundTripsCleanly("[booking:summer-camp]")).toBe(true);
  });

  it("keeps inline, marked, code-block, and invalid booking shortcodes as ordinary nodes", () => {
    const doc = parseMarkdown(
      "See [booking:summer-camp] here\n\n**[booking:summer-camp]**\n\n```\n[booking:summer-camp]\n```\n\n[booking:../admin]",
    );
    for (const i of range(0, doc.childCount)) {
      expect(doc.child(i).type.name).not.toBe("booking_embed");
    }
  });

  it("serializes and parses booking_embed nodes through ProseMirror DOM rules", async () => {
    const { installDom, cleanup } = createDomInstaller();
    const window = installDom("");
    try {
      const doc = parseMarkdown("[booking:summer-camp]");
      const fragment = DOMSerializer.fromSchema(
        markdownSchema,
      ).serializeFragment(doc.content, { document: window.document });
      const host = window.document.createElement("div");
      host.appendChild(fragment);
      expect(host.innerHTML).toBe(
        '<div class="md-booking-embed" data-booking-embed="summer-camp">[booking:summer-camp]</div>',
      );
      const reparsed = DOMParser.fromSchema(markdownSchema).parse(host);
      expect(serializeMarkdown(reparsed)).toBe("[booking:summer-camp]");
    } finally {
      await cleanup();
    }
  });

  it("round-trips and DOM-serializes standalone [embed:url:ratio] media_embed nodes", async () => {
    const source =
      "Intro\n\n[embed:https://www.youtube.com/embed/abc:16/9]\n\nOutro";
    const doc = parseMarkdown(source);
    expect(doc.childCount).toBe(3);
    expect(doc.child(1).type.name).toBe("media_embed");
    expect(doc.child(1).attrs).toEqual({
      aspectRatio: "16/9",
      url: "https://www.youtube.com/embed/abc",
    });
    expect(serializeMarkdown(doc)).toBe(source);
    expect(roundTripsCleanly(source)).toBe(true);

    const { installDom, cleanup } = createDomInstaller();
    const window = installDom("");
    try {
      const single = parseMarkdown(
        "[embed:https://www.youtube.com/embed/abc:16/9]",
      );
      const fragment = DOMSerializer.fromSchema(
        markdownSchema,
      ).serializeFragment(single.content, { document: window.document });
      const host = window.document.createElement("div");
      host.appendChild(fragment);
      expect(host.innerHTML).toBe(
        '<div class="md-media-embed" data-media-aspect-ratio="16/9" data-media-embed-url="https://www.youtube.com/embed/abc">[embed:https://www.youtube.com/embed/abc:16/9]</div>',
      );
      const reparsed = DOMParser.fromSchema(markdownSchema).parse(host);
      expect(serializeMarkdown(reparsed)).toBe(
        "[embed:https://www.youtube.com/embed/abc:16/9]",
      );
    } finally {
      await cleanup();
    }
  });
});
