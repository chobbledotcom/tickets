// effects: pure
/** Wire request schemas for POST /api/admin/attendees and
 *  PUT /api/admin/attendees/:attendeeId. The resource table, API docs, CLI
 *  describe, and server route handlers all read these schemas. */

import * as v from "valibot";
import {
  ExternalSourceIdSchema,
  RequiredExternalIdSchema,
} from "#features/external-sources/api-schema.ts";
import type { CreateAdjustment } from "#shared/checkout/complete.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { issueMessage } from "#shared/rest/api-body-fields.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { requiredTextSchema } from "#shared/validation/string.ts";
import {
  epochMsToIso,
  instantToEpochMs,
  isInstant,
} from "#shared/validation/timestamp.ts";
import { MAX_DURATION_DAYS } from "#types";
import {
  AdjustmentItemSchema,
  LinePriceSchema,
  PaymentItemSchema,
  UpdateAdjustmentItemSchema,
} from "./booking-inputs.ts";

const LINE_ERROR = `{at} needs a positive listingId and quantity, and a whole durationDays from 1 to ${MAX_DURATION_DAYS}`;
const CREATED_ERROR = "created must be a valid instant as 2026-09-01T09:00:00Z";
const TOKEN_ERROR = "ticketToken must be non-empty text";

/** One booking line in a create or update body. Keys stay alphabetical so
 *  generated API docs list them in stable order. */
export const AttendeeLineSchema = v.strictObject(
  {
    date: v.optional(v.nullable(v.string(LINE_ERROR))),
    durationDays: v.optional(
      v.pipe(
        integerAtLeast(1, LINE_ERROR),
        v.maxValue(MAX_DURATION_DAYS, LINE_ERROR),
      ),
    ),
    listingId: integerAtLeast(1, LINE_ERROR),
    price: LinePriceSchema,
    quantity: integerAtLeast(1, LINE_ERROR),
  },
  LINE_ERROR,
);

export type AttendeeLineInput = v.InferOutput<typeof AttendeeLineSchema>;

const QUESTION_ID_ERROR = "{at}.questionId must be a positive whole number";

/** One answer item in a create or update body. Domain checks in
 *  `api-attendee-answers.ts` validate display-type compatibility and booked slots. */
export const AttendeeAnswerItemSchema = v.strictObject(
  {
    answerId: v.optional(v.unknown()),
    freeText: v.optional(v.unknown()),
    line: v.optional(v.unknown()),
    questionId: integerAtLeast(1, QUESTION_ID_ERROR),
  },
  issueMessage(QUESTION_ID_ERROR, "{at} must name a question and an answer"),
);

export type AttendeeAnswerItem = v.InferOutput<typeof AttendeeAnswerItemSchema>;

const optionalContactText = (field: string) =>
  v.optional(v.string(`${field} must be text`));

const NameSchema = requiredTextSchema("name is required");

const StatusSchema = v.optional(
  v.pipe(
    v.string("status must be text"),
    v.trim(),
    v.nonEmpty("status must be text"),
  ),
);

const CreatedSchema = v.optional(
  v.pipe(
    v.string(CREATED_ERROR),
    v.check(isInstant, CREATED_ERROR),
    v.transform((raw) => epochMsToIso(instantToEpochMs(raw))),
  ),
);

const TicketTokenSchema = v.optional(
  v.pipe(
    v.string(TOKEN_ERROR),
    v.trim(),
    v.nonEmpty(TOKEN_ERROR),
    v.maxLength(
      MAX_INPUT_LENGTH,
      `ticketToken must be ${MAX_INPUT_LENGTH} characters or fewer`,
    ),
  ),
);

const PaymentsSchema = v.optional(
  v.array(PaymentItemSchema, "payments must be an array"),
);

const AnswersSchema = v.optional(
  v.array(AttendeeAnswerItemSchema, "answers must be an array"),
);

const SharedContactEntries = {
  address: optionalContactText("address"),
  answers: AnswersSchema,
  email: optionalContactText("email"),
  payments: PaymentsSchema,
  phone: optionalContactText("phone"),
  special_instructions: optionalContactText("special_instructions"),
  status: StatusSchema,
};

const createOnlyForbidden = (key: string) =>
  v.optional(v.never(`${key} cannot be changed`));

const RAW_CREATE_ATTENDEE_SCHEMA = v.pipe(
  v.strictObject({
    ...SharedContactEntries,
    adjustments: v.optional(
      v.array(AdjustmentItemSchema, "adjustments must be an array"),
    ),
    created: CreatedSchema,
    external_id: v.optional(RequiredExternalIdSchema),
    external_source_id: v.optional(ExternalSourceIdSchema),
    lines: v.pipe(
      v.array(
        AttendeeLineSchema,
        issueMessage("lines is required", "lines must be an array"),
      ),
      v.minLength(1, "Add at least one booking line"),
    ),
    name: NameSchema,
    notifications: v.optional(v.boolean("notifications must be true or false")),
    ticketToken: TicketTokenSchema,
  }),
  v.check(
    ({ external_id, external_source_id }) =>
      (external_id === undefined) === (external_source_id === undefined),
    "external_source_id and external_id go together",
  ),
);

const RAW_UPDATE_ATTENDEE_SCHEMA = v.strictObject({
  ...SharedContactEntries,
  adjustments: v.optional(
    v.array(UpdateAdjustmentItemSchema, "adjustments must be an array"),
  ),
  created: createOnlyForbidden("created"),
  deleteRemovedAnswers: v.optional(
    v.boolean("deleteRemovedAnswers must be true or false"),
  ),
  external_id: createOnlyForbidden("external_id"),
  external_source_id: createOnlyForbidden("external_source_id"),
  lines: v.optional(
    v.pipe(
      v.array(AttendeeLineSchema, "lines must be an array"),
      v.minLength(1, "Add at least one booking line"),
    ),
  ),
  name: v.optional(NameSchema),
  notifications: createOnlyForbidden("notifications"),
  ticketToken: createOnlyForbidden("ticketToken"),
});

type AttendeeWriteBase = {
  address?: string | undefined;
  adjustments?: CreateAdjustment[] | undefined;
  answers?: AttendeeAnswerItem[] | undefined;
  email?: string | undefined;
  payments?: number[] | undefined;
  phone?: string | undefined;
  special_instructions?: string | undefined;
  status?: string | undefined;
};

/** Validated create body output. */
type ParsedCreateAttendeeBody = AttendeeWriteBase & {
  created?: string | undefined;
  external_id?: string | undefined;
  external_source_id?: number | undefined;
  lines: AttendeeLineInput[];
  name: string;
  notifications?: boolean | undefined;
  ticketToken?: string | undefined;
};

/** Validated update body output. */
type ParsedUpdateAttendeeBody = AttendeeWriteBase & {
  deleteRemovedAnswers?: boolean | undefined;
  lines?: AttendeeLineInput[] | undefined;
  name?: string | undefined;
};

/** Wire create body schema for POST /api/admin/attendees. */
export const CreateAttendeeBodySchema: v.GenericSchema<
  v.InferInput<typeof RAW_CREATE_ATTENDEE_SCHEMA>,
  ParsedCreateAttendeeBody
> = RAW_CREATE_ATTENDEE_SCHEMA;

/** Wire update body schema for PUT /api/admin/attendees/:attendeeId. */
export const UpdateAttendeeBodySchema: v.GenericSchema<
  v.InferInput<typeof RAW_UPDATE_ATTENDEE_SCHEMA>,
  ParsedUpdateAttendeeBody
> = RAW_UPDATE_ATTENDEE_SCHEMA;
