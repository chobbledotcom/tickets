// effects: pure
/**
 * The body text for a `<textarea>` that shows stored user content.
 *
 * HTML parsing drops the first newline directly after a `<textarea>` start
 * tag. Without padding, a value starting with a newline loses it on first
 * render, and saving quietly changes the text. The body adds one spare
 * newline for the parser to eat so the value reaches the browser untouched.
 */

export const textareaBody = (value: string): string => `\n${value}`;
