// effects: pure
/**
 * ProseMirror configuration for the rich markdown editor — the pure, DOM-free
 * half (`markdown-editor.ts` is the DOM shell).
 *
 * The CommonMark schema and markdown-it parser make the document model exactly
 * the markdown the server renders with `#shared/markdown.ts`. Rendering and
 * sanitisation stay server-side. This module only converts between markdown
 * text and the editing document.
 */

import {
  baseKeymap,
  chainCommands,
  exitCode,
  toggleMark,
} from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  undoInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import {
  defaultMarkdownParser,
  defaultMarkdownSerializer,
  MarkdownParser,
  MarkdownSerializer,
  schema,
} from "prosemirror-markdown";
import { type Node, type NodeSpec, Schema } from "prosemirror-model";
import {
  liftListItem,
  sinkListItem,
  splitListItem,
} from "prosemirror-schema-list";
import { type Command, EditorState, type Transaction } from "prosemirror-state";
import { range } from "#fp";
import {
  bookingShortcode,
  parseBookingShortcode,
} from "#shared/booking-embed.ts";
import {
  mediaEmbedShortcode,
  parseMediaEmbedShortcode,
} from "#shared/media-embed.ts";
import { requireValue } from "#shared/required-value.ts";

const mediaShortcodeFromNode = (node: Node): string =>
  mediaEmbedShortcode({
    aspectRatio: String(node.attrs.aspectRatio),
    url: String(node.attrs.url),
  });

const embedAtomSpec = (spec: {
  readonly attrs: Record<string, Record<string, never>>;
  readonly domAttrs: (node: Node) => Record<string, string>;
  readonly getAttrs: (dom: HTMLElement) => Record<string, string | null>;
  readonly shortcode: (node: Node) => string;
  readonly tag: string;
}): NodeSpec => ({
  atom: true,
  attrs: spec.attrs,
  group: "block",
  parseDOM: [{ getAttrs: spec.getAttrs, tag: spec.tag }],
  selectable: true,
  toDOM: (node: Node) => ["div", spec.domAttrs(node), spec.shortcode(node)],
});

/** CommonMark schema extended with block atom nodes for booking and media
 * embed shortcodes. */
export const markdownSchema = new Schema({
  marks: schema.spec.marks,
  nodes: schema.spec.nodes
    .addToEnd(
      "booking_embed",
      embedAtomSpec({
        attrs: { slug: {} },
        domAttrs: (node) => ({
          class: "md-booking-embed",
          "data-booking-embed": String(node.attrs.slug),
        }),
        getAttrs: (dom) => ({ slug: dom.getAttribute("data-booking-embed") }),
        shortcode: (node) => bookingShortcode(String(node.attrs.slug)),
        tag: "div[data-booking-embed]",
      }),
    )
    .addToEnd(
      "media_embed",
      embedAtomSpec({
        attrs: { aspectRatio: {}, url: {} },
        domAttrs: (node) => ({
          class: "md-media-embed",
          "data-media-aspect-ratio": String(node.attrs.aspectRatio),
          "data-media-embed-url": String(node.attrs.url),
        }),
        getAttrs: (dom) => ({
          aspectRatio: dom.getAttribute("data-media-aspect-ratio"),
          url: dom.getAttribute("data-media-embed-url"),
        }),
        shortcode: mediaShortcodeFromNode,
        tag: "div[data-media-embed-url]",
      }),
    ),
});

const requireSchemaEntries = <K extends string, T>(
  entries: Readonly<Record<string, T>>,
  kind: string,
  names: readonly K[],
): Record<K, T> =>
  Object.fromEntries(
    names.map((name) => [
      name,
      requireValue(entries[name], `Missing schema ${kind}: ${name}`),
    ]),
  ) as Record<K, T>;

/** Typed node types from `markdownSchema`, verified once at module load. */
export const markdownNodes = requireSchemaEntries(
  markdownSchema.nodes,
  "node",
  [
    "blockquote",
    "booking_embed",
    "bullet_list",
    "code_block",
    "doc",
    "hard_break",
    "heading",
    "image",
    "list_item",
    "media_embed",
    "ordered_list",
    "paragraph",
  ] as const,
);

/** Typed mark types from `markdownSchema`, verified once at module load. */
export const markdownMarks = requireSchemaEntries(
  markdownSchema.marks,
  "mark",
  ["em", "link", "strong"] as const,
);

const markdownParser = new MarkdownParser(
  markdownSchema,
  defaultMarkdownParser.tokenizer,
  defaultMarkdownParser.tokens,
);

const markdownSerializer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    booking_embed(state, node) {
      state.write(bookingShortcode(String(node.attrs.slug)));
      state.closeBlock(node);
    },
    media_embed(state, node) {
      state.write(mediaShortcodeFromNode(node));
      state.closeBlock(node);
    },
  },
  defaultMarkdownSerializer.marks,
);

const toEmbedOrKeep = (child: Node): Node => {
  if (
    child.type !== markdownNodes.paragraph ||
    child.childCount !== 1 ||
    !child.firstChild?.isText ||
    child.firstChild.marks.length > 0
  ) {
    return child;
  }
  const slug = parseBookingShortcode(child.textContent);
  if (slug !== undefined) return markdownNodes.booking_embed.create({ slug });
  const media = parseMediaEmbedShortcode(child.textContent);
  return media === undefined ? child : markdownNodes.media_embed.create(media);
};

/** Parse markdown text into an editing document. */
export const parseMarkdown = (text: string): Node => {
  const parsed = markdownParser.parse(text);
  const children = Array.from({ length: parsed.childCount }, (_, index) =>
    toEmbedOrKeep(parsed.child(index)),
  );
  return markdownNodes.doc.create(parsed.attrs, children);
};

/** Serialize an editing document back to markdown text. */
export const serializeMarkdown = (doc: Node): string =>
  markdownSerializer.serialize(doc);

/**
 * True when the markdown survives a parse→serialize round trip unchanged
 * (modulo outer whitespace). The rich editor can hold such markdown without
 * rewriting anything.
 *
 * False for syntax outside the CommonMark schema: GFM tables collapse to a
 * paragraph. False also for spellings the serializer normalizes, for example
 * `- ` bullets become `* `. In those cases, a rich-mode edit silently rewrites
 * the stored text.
 */
export const roundTripsCleanly = (text: string): boolean =>
  serializeMarkdown(parseMarkdown(text)).trim() === text.trim();

const insertHardBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  dispatch?.(
    state.tr
      .replaceSelectionWith(markdownNodes.hard_break.create())
      .scrollIntoView(),
  );
  return true;
});

/**
 * Fix the attrs of nested lists on the sunk transaction. A cross-depth
 * selection can sink a range whose mapped caret starts inside a pre-existing
 * nested list with a new ancestor above it. Every list around the caret is
 * checked. A list gets `tight: true` when no list of the same type existed at
 * the mapped-back position before the command. Lists reused instead of created
 * keep their own flags.
 */
const tightenFreshNestedList = (before: Node, tr: Transaction): Transaction => {
  const back = tr.mapping.invert();
  const $from = tr.selection.$from;
  return range(1, $from.depth + 1)
    .toReversed()
    .reduce((fixed, depth) => {
      const node = $from.node(depth);
      if (
        node.type !== markdownNodes.bullet_list &&
        node.type !== markdownNodes.ordered_list
      ) {
        return fixed;
      }
      if (node.attrs.tight) return fixed;
      const start = $from.before(depth);
      const oldNode = before.nodeAt(back.map(start, -1));
      return oldNode?.type !== node.type
        ? fixed.setNodeMarkup(start, undefined, { ...node.attrs, tight: true })
        : fixed;
    }, tr);
};

/**
 * Tab: sink the list item. A nested list the command creates anew carries
 * the schema's `tight: false` default. The serializer writes a blank line
 * between the items of such a list, so the attrs are fixed on the command's
 * own transaction.
 */
const sinkListItemTight = (): Command => (state, dispatch) => {
  if (!dispatch) return sinkListItem(markdownNodes.list_item)(state);
  const ok = sinkListItem(markdownNodes.list_item)(state, (tr: Transaction) => {
    dispatch(tightenFreshNestedList(state.doc, tr));
  });
  return ok;
};

/**
 * The editor's own key bindings. `baseKeymap` is added after this map and
 * handles everything else. Each binding here covers only its specific
 * structure and falls through by returning false.
 */
export const editorKeymap = (): Record<string, Command> => ({
  Backspace: undoInputRule,
  Enter: splitListItem(markdownNodes.list_item),
  "Mod-b": toggleMark(markdownMarks.strong),
  "Mod-i": toggleMark(markdownMarks.em),
  "Mod-y": redo,
  "Mod-z": undo,
  "Shift-Enter": insertHardBreak,
  "Shift-Mod-z": redo,
  "Shift-Tab": liftListItem(markdownNodes.list_item),
  Tab: sinkListItemTight(),
});

/** Typing `[text](url)` converts to a real link, matching the markdown
 * syntax the formatting-help page teaches. */
const linkRule = (): InputRule =>
  new InputRule(/\[([^\]]+)\]\(([^()\s]+)\)$/, (state, match, start, end) =>
    state.tr.replaceWith(
      start,
      end,
      markdownSchema.text(
        requireValue(match[1], "Link rule matched without text"),
        [
          markdownMarks.link.create({
            href: requireValue(match[2], "Link rule matched without URL"),
          }),
        ],
      ),
    ),
  );

/** Markdown-style block shortcuts: `- `, `1. `, `> `, `# `–`###### `, ```. */
export const editorInputRules = (): InputRule[] => [
  // The markdown schema defaults new lists to `tight: false`, which the
  // serializer writes out with a blank line between the items. Lists the
  // user builds by typing stay tight.
  wrappingInputRule(/^\s*([-+*])\s$/, markdownNodes.bullet_list, () => ({
    tight: true,
  })),
  wrappingInputRule(/^(\d+)\.\s$/, markdownNodes.ordered_list, (match) => ({
    order: Number(match[1]),
    tight: true,
  })),
  wrappingInputRule(/^\s*>\s$/, markdownNodes.blockquote),
  textblockTypeInputRule(/^(#{1,6})\s$/, markdownNodes.heading, (match) => ({
    level: requireValue(match[1], "Heading rule matched without hashes").length,
  })),
  textblockTypeInputRule(/^```$/, markdownNodes.code_block),
  linkRule(),
];

/** Build a fresh editor state from markdown text, with all plugins wired. */
export const createEditorState = (markdown: string): EditorState =>
  EditorState.create({
    doc: parseMarkdown(markdown),
    plugins: [
      inputRules({ rules: editorInputRules() }),
      keymap(editorKeymap()),
      keymap(baseKeymap),
      history(),
    ],
  });
