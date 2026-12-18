// effects: pure
import { escapeHtml } from "#jsx/escape-html.ts";

/** Control characters forbidden in XML 1.0 documents (C0 except tab, LF, CR). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 forbids these C0 control characters
const XML_ILLEGAL_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

/** Extend HTML escaping with a replacement for apostrophes. XML and the
 * email HTML bodies escape the same set. They differ only in that one token. */
export const escapeHtmlApostrophes =
  (apostrophe: string) =>
  (text: string): string =>
    // A function replacement: a string replacement turns a `$` in the token
    // into a match reference.
    escapeHtml(text).replace(/'/g, () => apostrophe);

const escapeXmlChars = escapeHtmlApostrophes("&apos;");

/** Escape text for XML: drop illegal XML 1.0 control characters, then escape
 * HTML characters and apostrophes. */
export const escapeXml = (text: string): string =>
  escapeXmlChars(text.replace(XML_ILLEGAL_CONTROLS, ""));
