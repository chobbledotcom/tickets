// effects: pure
/** True when the text is a full address that starts with http:// or
 *  https://. */
export const isWebAddress = (text: string): boolean =>
  URL.canParse(text) && ["http:", "https:"].includes(new URL(text).protocol);
