// effects: pure
/**
 * Markdown rendering for user-authored content.
 *
 * Two layers of defence keep rendered output safe to inject as HTML:
 *  1. Raw HTML in the source is escaped (so `<script>` etc. become text).
 *  2. Link/image URLs are restricted to a safe scheme allowlist, so
 *     `javascript:`/`data:` URLs cannot smuggle script execution past step 1.
 */

import { assert } from "@std/assert";
import { Lexer, Marked, type Token, type Tokens } from "marked";
import { once } from "#fp";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { bookingEmbedExtension } from "#shared/booking-embed.ts";
import { mapWithState } from "#shared/fp-cells.ts";
import { shortFormImageId } from "#shared/images/short-form.ts";
import { mediaEmbedExtension } from "#shared/media-embed.ts";
import {
  addEmbedFrameOrigin,
  getIframeMode,
  getPageImageUrls,
} from "#shared/request-context.ts";

/** URL schemes permitted in links and images. */
const SAFE_URL_SCHEMES = ["http:", "https:", "mailto:", "tel:"] as const;

/**
 * True when a link/image URL is safe to render. Relative URLs (no scheme) are
 * allowed. Absolute URLs must use a scheme from {@link SAFE_URL_SCHEMES}.
 * ASCII control characters and spaces are stripped first so `java\tscript:`
 * cannot bypass the scheme check.
 */
export const isSafeUrl = (url: string): boolean => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip C0 controls browsers ignore
  const cleaned = url.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  const scheme = cleaned.match(/^([a-z][a-z0-9+.-]*):/);
  return scheme
    ? (SAFE_URL_SCHEMES as readonly string[]).includes(`${scheme[1]}:`)
    : true;
};

/** A link or image token carries an href we want to vet. */
const hasHref = (token: Token): token is Token & { href: string } =>
  (token.type === "link" || token.type === "image") &&
  typeof (token as { href?: unknown }).href === "string";

/** One image token's address: the editor's short form (`img#N`) resolves to
 * the image's uid URL in the render's table. Any other address stays as
 * written. An id the table lacks leaves no address. */
const resolveImageAddress = (
  token: Token,
  imageUrls: ReadonlyMap<number, string>,
): void => {
  if (token.type !== "image" || typeof token.href !== "string") return;
  const id = shortFormImageId(token.href);
  // single-assignment-ignore: Mutates marked token href in walkTokens hook.
  token.href = id === undefined ? token.href : (imageUrls.get(id) ?? "");
};

/** The per-render token walk. A short-form image reference (`![alt](img#7)`)
 * written by the editor's image dropdown resolves to the image's uid URL in
 * the render's table. The table is the request's page-image slot, or the
 * call site's override. An image with no address afterwards renders as its
 * alt text. The address is missing when the table lacks the id, or when the
 * safety check strips the URL. An `<img src="">` makes the browser request
 * the page itself. Links and code spans never carry the rewrite. Unsafe
 * link URLs strip to nothing. */
const walkTokensFor =
  (imageUrls: ReadonlyMap<number, string>) =>
  (token: Token): void => {
    resolveImageAddress(token, imageUrls);
    // single-assignment-ignore: Clears unsafe href in marked walkTokens hook.
    if (hasHref(token) && !isSafeUrl(token.href)) token.href = "";
    if (token.type === "image" && token.href === "") {
      // single-assignment-ignore: Demotes empty image token in walkTokens hook.
      (token as Tokens.Generic).type = "text";
    }
  };

/** Built on first render, not at module load. `new Marked(...)` compiles
 * tokenizer regexes, so deferring keeps that work off non-markdown cold boots.
 * `once` returns synchronously for synchronous callers. The token walk runs
 * per call so each render carries its own image-url table. */
const createMarked = () =>
  new Marked({
    renderer: {
      html({ raw }) {
        return escapeHtml(raw);
      },
    },
  });

const md = once(createMarked);

const pageMd = once(() => {
  const mediaTitle = () => t("public.media_embed_title");
  return createMarked().use({
    extensions: [
      bookingEmbedExtension(() => t("public.booking_embed_title")),
      mediaEmbedExtension(mediaTitle, addEmbedFrameOrigin),
    ],
  });
});

const rendererFor =
  (parser: () => Marked) =>
  (
    text: string,
    imageUrls: ReadonlyMap<number, string> = getPageImageUrls(),
  ): string =>
    parser().parse(text, { walkTokens: walkTokensFor(imageUrls) }) as string;

/** Renders block markdown, escaping raw HTML and stripping unsafe URLs. An
 * `img#N` reference resolves through `imageUrls`. Without the argument, it
 * resolves through the request's page-image slot, which the page's loaders
 * fill with `addPageImageUrls` (see `#db/image-urls.ts`). A missing entry
 * renders no image, and the alt text shows. The override exists for a render
 * whose table is not the page's, such as the site footer. */
export const renderMarkdown = rendererFor(md);

/** Renders public site page markdown with booking and media embeds.
 * Suppressed inside iframe mode so embeds never nest. */
export const renderPageMarkdown = rendererFor(() =>
  getIframeMode() ? md() : pageMd(),
);

/** Inline token types that do not add any HTML structure beyond plain text
 * inside a `<p>`. If a paragraph contains only these, the rendered markdown is
 * just `<p>plain text</p>` — safe to embed inside a `<label>`. Anything else
 * (strong, em, links, lists, headings, code, etc.) counts as "complex". */
const PLAIN_INLINE_TYPES = ["text", "escape", "space", "br"] as const;

/** True when `text` renders as a single plain-text `<p>` without formatting,
 * links, lists, headings, code, blockquotes, tables, or extra paragraphs.
 * When true, the question can serve as the control's clickable label. When
 * false, render it as a prose block above the control. */
export const isSimpleMarkdown = (text: string): boolean => {
  const tokens = Lexer.lex(text);
  // Filter out trivial space tokens so a blank line does not count as a block.
  const meaningful = tokens.filter((tok) => tok.type !== "space");
  if (meaningful.length !== 1) return false;
  const para = meaningful[0];
  if (para?.type !== "paragraph") return false;
  const inline = (para as Tokens.Paragraph).tokens;
  return inline.every((tok) =>
    (PLAIN_INLINE_TYPES as readonly string[]).includes(tok.type),
  );
};

/** A link target to strip: a URL prefix or a predicate function. Use a
 * predicate when one prefix cannot match, for example an owner-only tab under
 * a shared base URL. */
type LinkMatcher = string | ((href: string) => boolean);

/** What one rewrite pass does to the tokens it meets: it rewrites the leaf
 * kinds it names and walks every other token for children. */
type TokenRewrites = {
  /** Demote a link to its plain text when its target matches. */
  link?: LinkMatcher;
  /** Replace a picture's address. undefined keeps the address as written. */
  image?: ImageDestination;
};

/** The address one picture reference resolves to, or undefined to keep the
 * address the author wrote. */
type ImageDestination = (href: string) => string | undefined;

const linkMatches = (matcher: LinkMatcher, href: string): boolean =>
  typeof matcher === "string" ? href.startsWith(matcher) : matcher(href);

/** Runs one rewrite pass over the whole lexed source. The rewrite locates
 * each top-level token raw in the source and keeps the bytes between the
 * matches. A container rewrite keeps the bytes between its children the
 * same way. Marked consumes a repeated definition and pushes no token for
 * it, so the token raws do not cover the whole source. A raw that no
 * longer locates falls into a gap, so the rewrite keeps every byte of the
 * source. */
const rewriteLexedSource = (
  markdown: string,
  rewrites: TokenRewrites,
): string => rewriteChildren(markdown, Lexer.lex(markdown), rewrites, false);

/** Rewrite one token kind through the matcher. Keep every other byte. */
const rewriteSourceKind =
  <K extends keyof TokenRewrites>(kind: K) =>
  (markdown: string, matcher: NonNullable<TokenRewrites[K]>): string =>
    rewriteLexedSource(markdown, { [kind]: matcher } as TokenRewrites);

/** Replace each markdown link matching `matcher` with its plain text. Strips
 * links the viewer cannot open, for example owner-only admin pages, before
 * rendering. A rendered link promises access, so restricted viewers see plain
 * text instead. */
export const withoutLinksTo = rewriteSourceKind("link");

/** Rewrites each picture reference's address through `toUrl`, and keeps
 * every other byte of the source. A reference-style picture the table
 * resolves takes the editor's inline form, and its definition's address
 * resolves with it. The lexer parses code spans and fenced code blocks as
 * code, not as pictures. A reference inside them keeps the form the author
 * wrote, the way the HTML render shows it. A reference whose address
 * `toUrl` leaves undefined keeps its written form too. */
export const rewriteImageDestinations = rewriteSourceKind("image");

/** Replace child token source in order while preserving every byte between
 * children (markers, whitespace, table pipes, list bullets, and safe markdown). */
type LocatedSourcePart<Part> = {
  index: number;
  part: Part;
  source: string;
};

const locateSourceParts = <Part>(
  raw: string,
  parts: readonly Part[],
  sourceOf: (part: Part) => string,
): LocatedSourcePart<Part>[] =>
  mapWithState(parts, 0, (cursor, part) => {
    const source = sourceOf(part);
    const index = raw.indexOf(source, cursor);
    const nextCursor = index >= 0 ? index + source.length : cursor;
    return [nextCursor, { index, part, source }];
  });

const rewriteSourceParts = <Part>(
  raw: string,
  parts: readonly LocatedSourcePart<Part>[],
  rewrite: (part: Part) => string,
): string => {
  const state = parts.reduce(
    ({ cursor, out }, { index, part, source }) => ({
      cursor: index + source.length,
      out: out + raw.slice(cursor, index) + rewrite(part),
    }),
    { cursor: 0, out: "" },
  );
  return state.out + raw.slice(state.cursor);
};

const rewriteChildren = (
  raw: string,
  children: readonly Token[],
  rewrites: TokenRewrites,
  flattenMissing = true,
): string => {
  const initialParts = locateSourceParts(raw, children, (child) => child.raw);
  const parts =
    flattenMissing && initialParts.some(({ index }) => index < 0)
      ? locateSourceParts(
          raw,
          children.flatMap(leafTokens),
          (child) => child.raw,
        )
      : initialParts;
  return rewriteSourceParts(
    raw,
    parts.filter(({ index }) => index >= 0),
    (child) => rewriteToken(child, rewrites),
  );
};

/** Every cell of a table, header first, in source order. */
export const tableCells = (token: Tokens.Table): Tokens.TableCell[] => [
  ...token.header,
  ...token.rows.flat(),
];

const rewriteTable = (token: Tokens.Table, rewrites: TokenRewrites): string => {
  const cells = tableCells(token);
  const parts = locateSourceParts(token.raw, cells, (cell) => cell.text);
  // Marked normalizes escaped pipes (`\|` → `|`) in cell.text, so cells with
  // escaped pipes are not found in token.raw. Skip them instead of crashing.
  // Gap handling keeps their raw source, the table renders, and links in
  // matched cells are still demoted.
  return rewriteSourceParts(
    token.raw,
    parts.filter(({ index }) => index >= 0),
    (cell) => rewriteChildren(cell.text, cell.tokens, rewrites),
  );
};

export const isTableToken = (token: Token): token is Tokens.Table =>
  token.type === "table" && "header" in token && "rows" in token;

/** The tokens inside one token: a table's cell tokens, or the inline tokens a
 * block or a span holds. A list holds items, not tokens, so it gives none. */
export const childTokens = (token: Token): readonly Token[] => {
  if (isTableToken(token)) {
    return tableCells(token).flatMap((cell) => cell.tokens);
  }
  return "tokens" in token && Array.isArray(token.tokens) ? token.tokens : [];
};

/** Deepest parsed tokens in source order. Links and pictures stay whole so
 * their full source is replaced. Code tokens stay whole so link-looking code
 * advances the cursor without changing. */
const leafTokens = (token: Token): Token[] => {
  if (token.type === "link" || token.type === "image") return [token];
  const children = childTokens(token);
  return children.length > 0 ? children.flatMap(leafTokens) : [token];
};

/** The source of one inline picture, read the way marked reads it: the
 * written alt text, `](`, the address, and the optional title part. The alt
 * and title spellings are marked's own inline rules. A quoted title can hold
 * a closing parenthesis, so the match runs to the source's end instead of
 * the first one. */
const IMAGE_SOURCE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the control-character range is marked's own bare-address rule, which ends a bare address at the characters a URL never holds
  /^!\[((?:\[(?:\\[\s\S]|[^[\]\\])*\]|\\[\s\S]|`+(?!`)[^`]*?`+(?!`)|``+(?=\])|[^[\]\\`])*)\]\((\s*)((?:<(?:\\.|[^\n<>\\])+>|[^ \t\n\x00-\x1f]*))(?:(?:[ \t]+(?:\n[ \t]*)?|\n[ \t]*)(?:"(?:\\"?|[^"\\])*"|'(?:\\'?|[^'\\])*'|\((?:\\\)?|[^)\\])*\)))?\s*\)$/;

/** The name rule marked's tokenizer gives a reference and a definition: no
 * bare brackets, and a backslash escape survives. Copied from marked 18's
 * compiled rules, so the splices below read the source the same way marked
 * read it. */
const MARKED_LABEL = "(?!\\s*\\])(?:\\\\[\\s\\S]|[^\\[\\]\\\\])+";

/** The alt-text rule marked's tokenizer gives a picture reference: nested
 * balanced brackets, backslash escapes, and code spans, but no bare `]`.
 * Copied from marked 18's reflink rule. */
const MARKED_ALT_TEXT =
  "(?:\\[(?:\\\\[\\s\\S]|[^\\[\\]\\\\])*\\]|\\\\[\\s\\S]|`+(?!`)[^`]*?`+" +
  "(?!`)|``+(?=\\])|[^\\[\\]\\\\`])*?";

/** A reference-style picture's source as marked reads it, `![alt][name]`,
 * end-anchored. */
const REFERENCE_IMAGE_SOURCE = new RegExp(
  `^!\\[(${MARKED_ALT_TEXT})\\]\\[(${MARKED_LABEL})\\]$`,
);

/** A bare or collapsed picture reference's source as marked reads it,
 * `![alt]` or `![alt][]`, end-anchored. */
const SHORTCUT_IMAGE_SOURCE = new RegExp(
  `^!\\[(${MARKED_LABEL})\\](?:\\[\\])?$`,
);

/** A definition's source as marked reads it: the name, the colon, the
 * address, and the optional title, which can sit on the next line.
 * End-anchored, with the address captured between the parts the rewrite
 * keeps. Copied from marked 18's def rule. */
const IMAGE_DEFINITION_SOURCE = new RegExp(
  "^( {0,3}\\[(?:" +
    MARKED_LABEL +
    ")\\]: *(?:\\n[ \\t]*)?)" +
    "([^<\\s][^\\s]*|<.*?>)" +
    '((?:(?: +(?:\\n[ \\t]*)?| *\\n[ \\t]*)(?:"(?:\\\\"?|[^"\\\\])*"|' +
    "'[^'\\n]*(?:\\n[^'\\n]+)*\\n?'|\\([^()]*\\)))? *(?:\\n+|$))$",
);

/** The address marked reads from an address as written: trimmed, angle
 * brackets off, backslash escapes on punctuation undone. The token's `href`
 * holds the result. */
const markedHref = (dest: string): string => {
  const trimmed = dest.trim();
  const bare = trimmed.startsWith("<") ? trimmed.slice(1, -1) : trimmed;
  return bare.replace(/\\([\p{P}\p{S}])/gu, "$1");
};

/** The splice that replaces the address one rule's match holds. It reads
 * the token's own source from the match, and it gets the old and new
 * addresses. */
type SourceSplice = (
  match: RegExpExecArray,
  url: string,
  href: string,
) => string;

/** Splices one picture's resolved address into the inline form's source:
 * the alt text and the title keep their written bytes. */
/* jscpd:ignore-start -- regex match assertion on distinct capture groups */
const spliceInlineImage: SourceSplice = (match, url, href) => {
  const [, label, gap, dest] = match;
  // The three groups always join the match, and the address must read back
  // as the token's own address. A miss means this copy of marked's picture
  // rule drifted from marked itself.
  assert(
    label !== undefined &&
      gap !== undefined &&
      dest !== undefined &&
      markedHref(dest) === href,
    "The picture source match lost the token's address",
  );
  // `![` and `](` hold four characters around the label and the whitespace.
  const start = 4 + label.length + gap.length;
  return `${match.input.slice(0, start)}${url}${match.input.slice(start + dest.length)}`;
};
/* jscpd:ignore-end */

/** Splices the resolved address into a reference picture's source. The
 * reference becomes the editor's inline form, the way the HTML render shows
 * the picture. The alt text keeps its written bytes. */
const spliceReferenceImage: SourceSplice = (match, url) => {
  const alt = match[1];
  // The name always joins the match, so a miss means this copy of marked's
  // reference rules drifted from marked itself.
  assert(alt !== undefined, "The picture reference match lost the alt text");
  return `![${alt}](${url})`;
};

/** Splices the resolved address into a definition's source: the name, the
 * title, and the line's shape keep their written bytes. */
const spliceDefinition: SourceSplice = (match, url, href) => {
  const [, prefix, dest, suffix] = match;
  // The address must read back as the token's own address. A miss means this
  // copy of marked's definition rule drifted from marked itself.
  assert(
    prefix !== undefined &&
      dest !== undefined &&
      suffix !== undefined &&
      markedHref(dest) === href,
    "The definition source match lost the token's address",
  );
  return `${prefix}${url}${suffix}`;
};

/** One source rule a token's own source resolves through, and the splice
 * that replaces the address a match holds. */
type SourceRule = {
  apply: SourceSplice;
  source: RegExp;
};

/** The source rules each resolving token type resolves through, in marked's
 * own order. A picture takes its inline form, then its reference forms. A
 * definition resolves its own address. */
const SOURCE_RULES: Record<"image" | "def", readonly SourceRule[]> = {
  def: [{ apply: spliceDefinition, source: IMAGE_DEFINITION_SOURCE }],
  image: [
    { apply: spliceInlineImage, source: IMAGE_SOURCE },
    { apply: spliceReferenceImage, source: REFERENCE_IMAGE_SOURCE },
    { apply: spliceReferenceImage, source: SHORTCUT_IMAGE_SOURCE },
  ],
};

/** The first source rule that read a token's own source, and the match it
 * read. */
type FoundSource = { apply: SourceSplice; match: RegExpExecArray };

/** Replaces the address the first matching rule finds in a token's own
 * source, and keeps every other byte of that source. A source whose
 * address the rewrite leaves alone keeps its written form. */
const rewriteSource = (
  raw: string,
  href: string,
  toUrl: ImageDestination,
  rules: readonly SourceRule[],
): string => {
  const url = toUrl(href);
  if (url === undefined) return raw;
  const found = rules.reduce<FoundSource | undefined>(
    (read, { apply, source }) => {
      if (read) return read;
      const match = source.exec(raw);
      return match ? { apply, match } : undefined;
    },
    undefined,
  );
  // Every source marked hands this rewrite as a picture or a definition
  // matches one rule. A miss means this copy of marked's rules drifted
  // from marked itself.
  assert(found?.match, "No source rule read this token's source");
  return found.apply(found.match, url, href);
};

const rewriteToken = (token: Token, rewrites: TokenRewrites): string => {
  if (token.type === "link") {
    // `Token` is `MarkedToken | Tokens.Generic`. Generic has optional `tokens?`
    // and `type: string`, so narrowing on `type === "link"` leaves `tokens`
    // optional. The assert narrows it.
    assert(token.tokens, "Markdown link has no parsed text");
    if (rewrites.link !== undefined && linkMatches(rewrites.link, token.href)) {
      return rewriteChildren(token.text, token.tokens, rewrites);
    }
    // A kept link still passes its inner tokens on, so a picture inside the
    // link's text resolves.
    return rewriteChildren(token.raw, token.tokens, rewrites);
  }
  if (
    (token.type === "image" || token.type === "def") &&
    typeof token.href === "string" &&
    rewrites.image
  ) {
    return rewriteSource(
      token.raw,
      token.href,
      rewrites.image,
      SOURCE_RULES[token.type],
    );
  }
  if (isTableToken(token)) return rewriteTable(token, rewrites);
  if (token.type === "list") {
    return rewriteChildren(token.raw, token.items, rewrites);
  }
  if ("tokens" in token && Array.isArray(token.tokens)) {
    return rewriteChildren(token.raw, token.tokens, rewrites);
  }
  return token.raw;
};
