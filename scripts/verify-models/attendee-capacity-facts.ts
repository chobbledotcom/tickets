/** The checker fact shapes for the attendee capacity model. Each fact record
 *  has one valibot schema: the schema supplies the TS record type, and the
 *  derived type note feeds the TLA checker set. */

import * as v from "valibot";
import { tlaSchemaOf } from "#scripts/verify-models/data.ts";

/** One line's fact for the checker: which batch and slot it belongs to, its
 *  quantity, its edit kind, and the production capacity decision. A removed
 *  line is a desired set's absence, so it never becomes a fact. */
export const lineFieldsSchema = v.object({
  batch: v.string(),
  fits: v.boolean(),
  kind: v.picklist(["insert", "preserve", "update"]),
  listing: v.picklist(["one", "two"]),
  quantity: v.number(),
});
export type LineFact = v.InferOutput<typeof lineFieldsSchema>;

/** The database reads bracket the attempted write, not the first form read. */
/* jscpd:ignore-start -- static TLA fact Valibot schemas, not code */
export const batchFieldsSchema = v.object({
  batch: v.string(),
  commits: v.boolean(),
  lineCountAfter: v.number(),
  lineCountBefore: v.number(),
  preserveOnly: v.boolean(),
  service: v.boolean(),
  slot1AfterTotal: v.number(),
  slot1BeforeTotal: v.number(),
  slot2AfterTotal: v.number(),
  slot2BeforeTotal: v.number(),
});
export type BatchFact = v.InferOutput<typeof batchFieldsSchema>;

/** Only equality crosses the checker boundary for the encrypted details. */
const serviceFieldsSchema = v.object({
  afterDate: v.string(),
  afterExists: v.boolean(),
  afterName: v.string(),
  afterOne: v.number(),
  afterTwo: v.number(),
  batch: v.string(),
  beforeDate: v.string(),
  beforeExists: v.boolean(),
  beforeName: v.string(),
  beforeOne: v.number(),
  beforeTwo: v.number(),
  keptBlob: v.boolean(),
  originalDate: v.string(),
  originalOne: v.number(),
  originalTwo: v.number(),
  outcome: v.picklist(["saved", "stale", "deleted", "capacity"]),
  requestDate: v.string(),
  requestName: v.string(),
  requestOne: v.number(),
  requestTwo: v.number(),
  sameBlobAtWrite: v.boolean(),
  sameRevisionAtWrite: v.boolean(),
});
export type ServiceFact = v.InferOutput<typeof serviceFieldsSchema>;
/* jscpd:ignore-end */

export const lineTlaSchema = tlaSchemaOf(lineFieldsSchema);
export const batchTlaSchema = tlaSchemaOf(batchFieldsSchema);
export const serviceTlaSchema = tlaSchemaOf(serviceFieldsSchema);
