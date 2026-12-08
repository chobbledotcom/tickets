// effects: pure
/**
 * The one outside origin the custom CSS can pull fonts from. When the
 * stylesheet loads fonts.bunny.net, the page CSP must name that origin. The
 * browser blocks the fonts when the policy does not name it.
 */

/** The CSP source that covers both the stylesheet and its font files. */
export const BUNNY_FONTS_ORIGIN = "https://fonts.bunny.net";

const BUNNY_FONTS_HOST = "fonts.bunny.net";

const HEX_ESCAPE = /^[0-9a-f]{1,6}/i;

/** One read: the value and the position after it. */
type Span = [string, number];

/** Advance a state up to `limit` steps until `done` holds, with logarithmic
 * call depth so large stylesheets do not overflow the stack. */
const repeatUntil = <State>(
  initial: State,
  limit: number,
  done: (state: State) => boolean,
  step: (state: State) => State,
): State => {
  const run = (state: State, depth: number): State => {
    if (done(state)) return state;
    if (depth === 0) return step(state);
    return run(run(state, depth - 1), depth - 1);
  };
  const depth = limit <= 1 ? 0 : Math.ceil(Math.log2(limit));
  return run(initial, depth);
};

/** True when the character can appear inside an identifier. */
const isIdentChar = (c: string | undefined): boolean =>
  c !== undefined && (/[a-z0-9_-]/i.test(c) || c.charCodeAt(0) > 127);

/** True when the character is CSS whitespace. */
const isWhitespace = (c: string | undefined): boolean =>
  c !== undefined && /[ \t\n\r\f]/.test(c);

/** True when the position holds the start of a CSS newline: LF, FF, or CR
 * (the CR LF and CR FF pairs are one newline). */
const isNewline = (css: string, i: number): boolean =>
  css[i] === "\n" || css[i] === "\f" || css[i] === "\r";

/** True when the character is a raw CSS non-printable code point: U+0001 to
 * U+0008, U+000B, U+000E to U+001F, and U+007F. NUL has its own CSS
 * preprocessing, so it is not one. */
const isNonPrintable = (c: string): boolean => {
  const code = c.charCodeAt(0);
  return (
    (code >= 0x1 && code <= 0x8) ||
    code === 0xb ||
    (code >= 0xe && code <= 0x1f) ||
    code === 0x7f
  );
};

/** The value and position after one backslash that starts no hex escape. A
 * newline after the backslash joins the two lines and holds nothing. A
 * newline is LF, FF, CR, or the CR LF pair. A backslash at the end of the
 * text holds `eof`: nothing in a string, and the replacement character in an
 * unquoted url token. */
const afterBackslash = (
  css: string,
  i: number,
  value: string,
  eof: string,
): Span => {
  const c = css[i + 1];
  if (c === undefined) return [value + eof, i + 1];
  if (c === "\n" || c === "\f") return [value, i + 2];
  if (c === "\r") return [value, css[i + 2] === "\n" ? i + 3 : i + 2];
  return [value + c, i + 2];
};

/** How many whitespace characters follow a hex escape at `at`. */
const hexWhitespaceSkip = (css: string, at: number): number => {
  if (css[at] === "\r") return css[at + 1] === "\n" ? 2 : 1;
  return isWhitespace(css[at]) ? 1 : 0;
};

/** Append the one character at `i` to `value`. A character that starts a CSS
 * escape decodes the escape: up to six hex digits and one following
 * whitespace, or the literal next character. The whitespace is one newline,
 * and a newline is one or two characters. A value above the highest code
 * point holds the replacement character. */
const appendChar = (css: string, i: number, value: string, eof = ""): Span => {
  if (css[i] !== "\\") return [value + css[i], i + 1];
  const hex = HEX_ESCAPE.exec(css.slice(i + 1, i + 7));
  if (hex) {
    const code = Number.parseInt(hex[0], 16);
    const endOfHex = i + 1 + hex[0].length;
    return [
      value + (code > 0x10ffff ? "\u{FFFD}" : String.fromCodePoint(code)),
      endOfHex + hexWhitespaceSkip(css, endOfHex),
    ];
  }
  return afterBackslash(css, i, value, eof);
};

/** One run of characters with escapes decoded. The run ends at the first
 * character `stops` refuses. `eof` holds what a backslash at the end of the
 * text decodes to. Returns the value and the position of that character, or
 * the end of the text. */
const readRun = (
  css: string,
  i: number,
  stops: (c: string, at: number) => boolean,
  eof = "",
): Span =>
  repeatUntil<Span>(
    ["", i],
    css.length - i,
    ([, j]) => j >= css.length || stops(css[j]!, j),
    ([value, j]) => appendChar(css, j, value, eof),
  );

/** The position after one run of whitespace. */
const afterWhitespace = (css: string, i: number): number =>
  repeatUntil(
    i,
    css.length - i,
    (k) => !isWhitespace(css[k]),
    (k) => k + 1,
  );

/** The position after whitespace and comments between a quoted url string and
 * its close. */
const skipUrlGap = (css: string, i: number): number =>
  repeatUntil(
    afterWhitespace(css, i),
    css.length - i,
    (k) => !(css[k] === "/" && css[k + 1] === "*"),
    (k) => {
      const end = css.indexOf("*/", k + 2);
      return end === -1 ? css.length : afterWhitespace(css, end + 2);
    },
  );

/** The position after the parenthesis that closes a broken url token, or the
 * end of the text. A broken token fetches nothing, so its text does not
 * matter. */
const skipToClose = (css: string, i: number): number => {
  const end = css.indexOf(")", i);
  return end === -1 ? css.length : end + 1;
};

/** The characters that end one unquoted url token: the close parenthesis, a
 * quote, an open parenthesis, and whitespace. */
const stopsUrlRun = (c: string | undefined): boolean =>
  c === ")" || c === '"' || c === "'" || c === "(" || isWhitespace(c);

/** One url() body that stopped at whitespace: the value and the position
 * after the close when the close follows. The end of the text terminates the
 * token too. Nothing when the token is broken. */
const endUrlBody = (css: string, value: string, k: number): Span => {
  if (css[k] === ")") return [value, k + 1];
  if (css[k] === undefined) return [value, k];
  return ["", skipToClose(css, k)];
};

/** One string token: the decoded value between two equal quotes. The end of
 * the text terminates the string too. A raw newline makes it a bad string
 * that holds nothing, and the browser fetches nothing for it. */
const readString = (css: string, i: number, quote = css[i]!): Span => {
  const [value, j] = readRun(
    css,
    i + 1,
    (c) => c === quote || c === "\n" || c === "\r" || c === "\f",
  );
  if (css[j] === quote) return [value, j + 1];
  if (css[j] === undefined) return [value, j];
  return ["", j];
};

/** The address one url() token holds: a quoted string, or the raw unquoted
 * text to the closing parenthesis, with the surrounding whitespace gone.
 * The end of the text terminates the token. A quote or a parenthesis before
 * the close makes the token invalid, and an invalid token fetches
 * nothing. */
const readUrlBody = (css: string, i: number): Span => {
  const start = afterWhitespace(css, i);
  const c = css[start];
  if (c === '"' || c === "'") {
    const [value, after] = readString(css, start);
    // The gap between the string and the close holds whitespace and
    // comments: the tokenizer reads both between tokens.
    return endUrlBody(css, value, skipUrlGap(css, after));
  }
  const [raw, stopped] = readRun(
    css,
    start,
    (c, at) =>
      stopsUrlRun(c) ||
      isNonPrintable(c) ||
      (c === "\\" && isNewline(css, at + 1)),
    // An unquoted url escape at the end of the text holds the replacement
    // character, so the address matches the one Chromium fetches.
    "\u{FFFD}",
  );
  if (css[stopped] === ")") return [raw, stopped + 1];
  if (css[stopped] === undefined) return [raw, stopped];
  if (isWhitespace(css[stopped])) {
    return endUrlBody(css, raw, afterWhitespace(css, stopped));
  }
  // A raw newline after a backslash, a raw non-printable, a quote, or an
  // open parenthesis makes a bad url token. A bad url token fetches
  // nothing.
  return ["", skipToClose(css, stopped)];
};

/** True when one address token names the fonts origin. A scheme-relative
 * address resolves against the page. The site serves HTTPS, so it resolves
 * to the https origin. A non-default port or a lookalike host names a
 * resource the policy does not cover, so it must not count. */
const isBunnyFontsAddress = (address: string): boolean => {
  const resolved = address.startsWith("//") ? `https:${address}` : address;
  // Only an explicit https origin counts: the policy source is
  // scheme-specific. A relative address names a resource on the page's own
  // origin, not the fonts origin.
  if (!/^https:\/\//i.test(resolved)) return false;
  if (!URL.canParse(resolved)) return false;
  return new URL(resolved).host === BUNNY_FONTS_HOST;
};

/** The scanner state. The position, whether the walk sits in an @import
 * prelude, whether that prelude's address is read, and whether an address
 * named the fonts origin. */
type Scan = {
  inImport: boolean;
  matched: boolean;
  position: number;
  targetRead: boolean;
};

/** Next scanner state after one identifier or at-keyword. The decoded word
 * moves the scanner: @import opens a prelude whose first address token is the
 * stylesheet address, and url() reads an address token. Every other word is
 * plain text. The `at` flag says whether the word follows an @ sign. */
const scanWord = (css: string, i: number, scan: Scan, at: boolean): Scan => {
  const [word, next] = readRun(
    css,
    i,
    (c, pos) =>
      (c !== "\\" && !isIdentChar(c)) ||
      (c === "\\" && isNewline(css, pos + 1)),
  );
  const keyword = word.toLowerCase();
  if (at && keyword === "import") {
    return { ...scan, inImport: true, position: next, targetRead: false };
  }
  if (!at && keyword === "url" && css[next] === "(") {
    const [value, end] = readUrlBody(css, next + 1);
    return {
      ...scan,
      matched: isBunnyFontsAddress(value),
      position: end,
      targetRead: true,
    };
  }
  return { ...scan, position: next };
};

/** Next scanner state after one string token. A string is an address only
 * while the scanner waits for the @import stylesheet address. A string
 * elsewhere is data the browser never fetches. */
const scanString = (css: string, i: number, scan: Scan): Scan => {
  const [value, next] = readString(css, i);
  const waiting = scan.inImport && !scan.targetRead;
  return {
    ...scan,
    matched: waiting && isBunnyFontsAddress(value),
    position: next,
    targetRead: true,
  };
};

/** Move the scanner past one token. A comment outside a string hides its
 * text from the browser, so the scanner skips it. */
const scanToken = (css: string, scan: Scan): Scan => {
  const i = scan.position;
  const c = css[i];
  if (c === "/" && css[i + 1] === "*") {
    const end = css.indexOf("*/", i + 2);
    return { ...scan, position: end === -1 ? css.length : end + 2 };
  }
  if (c === '"' || c === "'") return scanString(css, i, scan);
  if (c === "@") return scanWord(css, i + 1, scan, true);
  if (c === ";" || c === "{" || c === "}") {
    return { ...scan, inImport: false, position: i + 1 };
  }
  if (isIdentChar(c) || c === "\\") return scanWord(css, i, scan, false);
  return { ...scan, position: i + 1 };
};

/** Advance one token, clamping position forward by at least one character so
 * the scan always ends. */
const advanceToken = (css: string, scan: Scan): Scan => {
  const next = scanToken(css, scan);
  return { ...next, position: Math.max(next.position, scan.position + 1) };
};

/** True when the custom CSS loads its stylesheet or a font file from
 * fonts.bunny.net.
 *
 * The scanner walks the stylesheet the way the CSS tokenizer walks it.
 * Strings keep their raw text, so comment text inside a string stays data.
 * Identifiers, strings, and url tokens decode their escapes, so an escaped
 * address or an escaped url() name still matches. The @import stylesheet
 * address and every url() token count. A string elsewhere never counts.
 *
 * The position clamp keeps the walk advancing by one character when a token
 * reader returns no progress, so the scan always ends. */
export const cssUsesBunnyFonts = (css: string): boolean => {
  const initial: Scan = {
    inImport: false,
    matched: false,
    position: 0,
    targetRead: false,
  };
  return repeatUntil(
    initial,
    css.length,
    (scan) => scan.position >= css.length || scan.matched,
    (scan) => advanceToken(css, scan),
  ).matched;
};
