// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { stringEntries } from "#shared/string-entries.ts";

/** Build URLSearchParams from a form's string fields, skipping file inputs. */
export const formSearchParams = (
  form: HTMLFormElement,
  keep?: (key: string, value: string) => boolean,
): URLSearchParams => {
  const entries = stringEntries(new FormData(form).entries());
  return new URLSearchParams(
    keep === undefined
      ? entries
      : entries.filter(([key, value]) => keep(key, value)),
  );
};
