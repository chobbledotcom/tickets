// effects: pure
/** Split text on a separator and drop the empty parts. With `trim`, each part
 *  loses the spaces around it first, so a part of only spaces is dropped too.
 *  A repeated separator adds no part. */
export const splitParts =
  (separator: string | RegExp, trim = false) =>
  (text: string): string[] =>
    text
      .split(separator)
      .map((part) => (trim ? part.trim() : part))
      .filter((part) => part !== "");

/** The non-blank lines of a block of text, each trimmed. */
export const nonBlankLines: (text: string) => string[] = splitParts(
  /\r?\n/,
  true,
);

/** The trimmed, non-blank entries of a comma-separated list. */
export const commaParts: (text: string) => string[] = splitParts(",", true);

/** Strip `prefix` and split the rest on the first `separator` when both sides
 *  are non-empty, or return null. */
export const splitPrefixedPair = (
  text: string,
  prefix: string,
  separator: string,
): readonly [string, string] | null => {
  if (!text.startsWith(prefix)) return null;
  const rest = text.slice(prefix.length);
  const sep = rest.indexOf(separator);
  if (sep <= 0 || sep === rest.length - 1) return null;
  return [rest.slice(0, sep), rest.slice(sep + 1)];
};
