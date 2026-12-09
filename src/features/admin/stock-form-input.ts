/** The form read that the stock record pages share. */

import type { FormParams } from "#shared/form-data.ts";
import { formFieldsInput, shownFieldKeys } from "#shared/rest/field-reads.ts";
import type { FieldSpecs, FieldsInput } from "#shared/rest/field-specs.ts";
import { formRevisionOrNull } from "#shared/stock/revision.ts";

/** The input of one save: the fields that the form shows, and the revision
 *  that the edit page read. A create sends no revision. */
const revisionFormInput =
  <const Fields extends FieldSpecs>(
    fields: Fields,
    getForm: () => { readonly fields: readonly { readonly name: string }[] },
  ) =>
  (
    values: object,
    form: FormParams,
  ): FieldsInput<Fields> & { expectedRevision: number | null } => ({
    ...formFieldsInput(
      fields,
      values,
      shownFieldKeys(fields, getForm().fields, []),
    ),
    expectedRevision: formRevisionOrNull(form),
  });

/** The form of a stock record page with the read of its input. The read
 *  keeps only the fields that the form shows. */
export const revisionForm = <
  const Fields extends FieldSpecs,
  Form extends { readonly fields: readonly { readonly name: string }[] },
>(
  fields: Fields,
  getForm: () => Form,
) => ({ form: getForm(), toInput: revisionFormInput(fields, getForm) });
