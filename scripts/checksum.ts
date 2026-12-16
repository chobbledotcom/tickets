/** FNV-1a over the text, as seven base-36 characters. Short and stable is the
 * whole contract: a registry records it beside a name, and it changes when the
 * text it was recorded against changes. */
export const shortHash = (text: string): string =>
  Array.from(text)
    .reduce(
      (hash, char) => Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0,
      0x811c9dc5,
    )
    .toString(36)
    .padStart(7, "0")
    .slice(-7);
