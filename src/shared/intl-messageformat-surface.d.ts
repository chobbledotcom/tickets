/**
 * Narrow `intl-messageformat` surface used by i18n formatting.
 *
 * @unread-fields provider-input: ts-types binds IntlMessageFormat in i18n.ts.
 */
export declare class IntlMessageFormat {
  constructor(
    message: string | unknown[],
    locales?: string | string[],
    overrideFormats?: undefined,
    opts?: { ignoreTag?: boolean },
  );
  format(values?: Record<string, unknown>): unknown;
}
