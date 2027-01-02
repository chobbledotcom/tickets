// effects: pure
/** The four flash message levels a page or form can show — a success note, a
 * warning, a neutral info note, or an error. Present only when there is a
 * message. Shared by the {@link Flash} component, cookie encoding, and any page
 * data that carries its own flash straight into that component. */
export const FLASH_LEVELS = ["success", "warning", "info", "error"] as const;

/** Visual level of a flash message. */
export type FlashLevel = (typeof FLASH_LEVELS)[number];

export type FlashFields = { [K in FlashLevel]?: string | undefined };

/** Whether a flash bag holds at least one non-empty message. */
export const hasFlashMessage = (fields: FlashFields): boolean =>
  FLASH_LEVELS.some((level) => Boolean(fields[level]));

/** The words of a flash message, which the caller wrote with `t`. This step
 *  names the boundary for a template so a page never prints a parser's
 *  sentence. */
export const flashMessage = (message: string): string => message;
