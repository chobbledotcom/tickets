// effects: pure
import type { FormParams } from "#shared/form-data.ts";
import { getDatetimeValue } from "#shared/forms/datetime-value.ts";
import type { Field } from "#shared/forms/field.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import { parseDateString } from "#shared/validation/date-string.ts";

export const DATETIME_PARTIAL_ERROR =
  "Please enter a date when providing a time, or leave both blank";

/** Read one Markdown box from submitted form data. The indentation of the
 *  first line stays, because four spaces start a code block. The blank lines
 *  before the text and the white space after it go. */
export const readSubmittedMarkdown = (form: FormParams, name: string): string =>
  markdownSource(form.get(name) ?? "");

/** Read one text-like box as a string: Markdown keeps indentation, `raw`
 *  keeps whitespace verbatim, and everything else trims. */
export const readSubmittedText = (form: FormParams, field: Field): string => {
  if (field.markdown) return readSubmittedMarkdown(form, field.name);
  if (field.raw) return form.get(field.name) ?? "";
  return form.getString(field.name);
};

/** Read one field from submitted form data using the field's input shape.
 *  A date-typed field is cleaned at this boundary: trimmed and validated as
 *  a real calendar day. An unusable date passes through raw, so the field's
 *  own validator reports its message. Every surface that reads a form gets
 *  the value without opting in. */
export const readSubmittedFieldValue = (
  form: FormParams,
  field: Field,
): string | null => {
  if (field.type === "datetime") {
    return getDatetimeValue(form, field.name);
  }
  if (field.type === "date") {
    const raw = form.getString(field.name);
    if (raw.trim() === "") return "";
    // A usable value is cleaned at this boundary. An unusable one passes
    // through raw, so the field's own validate hook reports its message.
    return parseDateString(raw) ?? raw;
  }
  return readSubmittedText(form, field);
};
