// effects: pure
/** One attempt to obtain JSON at an external boundary. */
export type JsonRead = { ok: true; value: unknown } | { ok: false };

/** One synchronous JSON parse attempt, carrying the parse error on failure. */
export type JsonParseResult =
  | { ok: true; value: unknown }
  | { error: unknown; ok: false };

/** Read JSON without choosing the caller's failure response. HTTP routes and
 * provider transports give malformed input different public meanings, but the
 * boundary operation itself is one shared mechanism. */
export const readJson = async (
  read: () => unknown | Promise<unknown>,
): Promise<JsonRead> => {
  try {
    return { ok: true, value: await read() };
  } catch {
    return { ok: false };
  }
};

const parseJsonInto = <T>(
  text: string,
  onOk: (value: unknown) => T,
  onError: (error: unknown) => T,
): T => {
  try {
    return onOk(JSON.parse(text));
  } catch (error) {
    return onError(error);
  }
};

/** Parse JSON text synchronously, returning the value or the parse error. */
export const parseJsonResult = (text: string): JsonParseResult =>
  parseJsonInto<JsonParseResult>(
    text,
    (value) => ({ ok: true, value }),
    (error) => ({ error, ok: false }),
  );

/** Parse JSON text, and let the caller decide what a torn text becomes. */
export const parseJsonWith =
  (onParseError: (error: unknown) => unknown) =>
  (text: string): unknown =>
    parseJsonInto(text, (value) => value, onParseError);

/** Parse text as JSON. Null is the documented answer for text that is not
 * JSON: the caller's schema check then refuses it like any other bad shape. */
export const parseJsonOrNull = parseJsonWith(() => null);
