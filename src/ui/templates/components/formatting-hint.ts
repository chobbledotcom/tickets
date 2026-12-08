// effects: pure
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";

/** Shared formatting hint linking to the standalone markdown help page. */
export const formattingHint = (): string =>
  `<a href="/admin/formatting" target="_blank" rel="noopener">${t(
    "common.formatting_help",
  )}</a>`;

export const SmallFormattingHint = (): JSX.Element =>
  Raw({ html: `<small>${formattingHint()}</small>` });
