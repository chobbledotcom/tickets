// effects: pure
/** Form tables: questions, answers, attributes, built sites, notes. */

import {
  ATTRIBUTE_SCOPES,
  ATTRIBUTE_TARGET_KINDS,
  DEFAULT_ATTRIBUTE_SCOPE,
} from "#db/attributes/target.ts";
import { UPDATE_TIERS } from "#db/built-sites/types.ts";
import { NOTE_ENTITIES } from "#db/notes/target.ts";
import { SYSTEM_NOTE_TYPES } from "#db/notes/types.ts";
import {
  DEFAULT_ANSWER_LEVEL,
  QUESTION_ANSWER_LEVELS,
  QUESTION_DISPLAY_TYPES,
} from "#db/question-types.ts";
import { sql } from "#db/sql.ts";
import { attendeeIdColumn, sortOrderColumn } from "./columns.ts";
import {
  checked,
  defaulted,
  oneOf,
  rowId,
  text,
  textOrNull,
  textStartingAtNull,
  textStartingBlank,
  wholeNumber,
  wholeNumberOrNull,
  wholeNumberStartingAtNull,
  wholeNumberStartingAtOne,
  wholeNumberStartingAtZero,
} from "./scalar-columns.ts";
import {
  type Column,
  declaredTables,
  type Index,
  plainIndex,
  uniqueIndex,
} from "./types.ts";

const answerLevelColumn = [
  "answer_level",
  oneOf(
    "answer_level",
    QUESTION_ANSWER_LEVELS,
  )(defaulted(text, DEFAULT_ANSWER_LEVEL)),
] as const satisfies Column;

// The booking line an answer belongs to. NULL for an answer to the whole
// booking, which is every row before this column.
const bookingRowColumn = [
  "booking_row_id",
  wholeNumberOrNull,
] as const satisfies Column;

const bookingAnswerIndex = (name: string): Index => ({
  columns: ["attendee_id", "question_id"],
  name,
  unique: true,
  where: sql`booking_row_id IS NULL`,
});

const lineAnswerIndex = (name: string): Index => ({
  columns: ["attendee_id", "question_id", "booking_row_id", "unit_index"],
  name,
  unique: true,
  where: sql`booking_row_id IS NOT NULL`,
});

/* jscpd:ignore-start -- static table schema data, not code */
export const questionTables = declaredTables([
  [
    "questions",
    {
      columns: [
        ["id", rowId],
        ["text", text],
        sortOrderColumn,
        [
          "display_type",
          oneOf(
            "display_type",
            QUESTION_DISPLAY_TYPES,
          )(defaulted(text, "radio")),
        ],
        ["assign_all", wholeNumberStartingAtZero],
        answerLevelColumn,
      ],
    },
  ],

  [
    "strings",
    {
      columns: [
        ["id", rowId],
        ["text_index", text],
        ["encrypted_text", text],
        ["used_count", wholeNumberStartingAtZero],
        ["created", textStartingBlank],
      ],
      indexes: [uniqueIndex("idx_strings_text_index", "text_index")],
    },
  ],

  [
    "answers",
    {
      columns: [
        ["id", rowId],
        ["question_id", wholeNumber],
        ["text", text],
        sortOrderColumn,
        // The price modifier this answer triggers (an "answer"-trigger
        // modifier), or NULL for an answer with no price effect. Many answers
        // may point at one tier. An answer has at most one modifier.
        ["modifier_id", wholeNumberOrNull],
        // Precomputed COUNT of attendee_answers rows for this answer,
        // maintained by the ANSWER_AGGREGATE_TRIGGERS so the question/answer
        // admin pages report how many times the answer was chosen without
        // scanning attendee_answers. Owner-editable on the answer edit page;
        // the recalculate flow rebuilds it from attendee_answers when it drifts.
        ["times_selected", wholeNumberStartingAtZero],
        // Deactivated answers (active = 0) are hidden on the public booking
        // form but still shown on the admin edit form for an attendee who
        // already selected them, so historic answers are never silently lost.
        ["active", wholeNumberStartingAtOne],
      ],
      indexes: [
        plainIndex("idx_answers_question_id", "question_id"),
        plainIndex("idx_answers_modifier_id", "modifier_id"),
      ],
    },
  ],

  [
    "listing_questions",
    {
      columns: [
        ["id", rowId],
        ["listing_id", wholeNumber],
        ["question_id", wholeNumber],
        sortOrderColumn,
      ],
      indexes: [
        plainIndex("idx_listing_questions_listing_id", "listing_id"),
        uniqueIndex(
          "idx_listing_questions_unique",
          "listing_id",
          "question_id",
        ),
      ],
    },
  ],

  [
    // Reusable attributes. The attribute name and option text are encrypted
    // like listing descriptions and custom questions. Filtering uses option
    // ids, so no plaintext index is needed. The scope names the kinds of
    // record that can select the options.
    "attributes",
    {
      columns: [
        ["id", rowId],
        ["name", text],
        sortOrderColumn,
        [
          "scope",
          oneOf(
            "scope",
            ATTRIBUTE_SCOPES,
          )(defaulted(text, DEFAULT_ATTRIBUTE_SCOPE)),
        ],
      ],
      indexes: [plainIndex("idx_attributes_sort_order", "sort_order")],
    },
  ],

  [
    "attribute_options",
    {
      columns: [
        ["id", rowId],
        ["attribute_id", wholeNumber],
        ["text", text],
        sortOrderColumn,
      ],
      indexes: [plainIndex("idx_attribute_options_attribute", "attribute_id")],
    },
  ],

  [
    // A selected option on a record. The link names the kind of record and
    // which one. The option points to its attribute, so the record does not
    // need a separate attribute row: one path handles one or many selected
    // options. No FKs: the delete path of each record prunes these rows.
    "attribute_option_links",
    {
      columns: [
        ["entity_type", oneOf("entity_type", ATTRIBUTE_TARGET_KINDS)(text)],
        ["entity_id", wholeNumber],
        ["option_id", wholeNumber],
      ],
      indexes: [
        uniqueIndex(
          "idx_attribute_option_links_unique",
          "entity_type",
          "entity_id",
          "option_id",
        ),
        plainIndex("idx_attribute_option_links_option", "option_id"),
      ],
    },
  ],

  [
    "built_sites",
    {
      columns: [
        ["id", rowId],
        ["site_data", text],
        ["assignable", wholeNumberStartingAtZero],
        ["assigned_attendee_id", wholeNumberStartingAtNull],
        ["assigned_listing_id", wholeNumberStartingAtNull],
        ["created", text],
        // Positive epoch milliseconds wait for completion. Negative values
        // own a provider operation, and zero is idle.
        ["database_key_rotation_started", wholeNumberStartingAtZero],
        ["renewal_token_index", textStartingAtNull],
        ["read_only_from", textStartingBlank],
        ["site_data_revision", wholeNumberStartingAtZero],
        // Release channel this site opts into: 'alpha' takes every deploy,
        // 'beta' takes beta + release, 'release' only stable releases. The
        // upgrade workflow passes the tier it is publishing and the master
        // returns only the sites at that tier or more eager (see UPDATE_TIERS
        // in built-sites.ts). Operational metadata, not PII, so it lives outside
        // the encrypted site_data blob and stays SQL-filterable.
        ["updates", oneOf("updates", UPDATE_TIERS)(defaulted(text, "release"))],
      ],
      indexes: [
        uniqueIndex(
          "idx_built_sites_renewal_token_index",
          "renewal_token_index",
        ),
        // An attendee list reads the sites of all its plan buyers at once.
        plainIndex(
          "idx_built_sites_buyer",
          "assigned_attendee_id",
          "assigned_listing_id",
        ),
      ],
    },
  ],

  [
    // The texts are copied ciphertext, not links. An original for a booking
    // row keeps the row's identity and listing path even after the row is gone.
    "answers_at_booking",
    {
      columns: [
        attendeeIdColumn,
        ["question_id", wholeNumber],
        ["question_text", text],
        ["answer_id", wholeNumberOrNull],
        [
          "answer_text",
          checked(sql`(answer_text IS NULL) = (answer_id IS NULL)`)(textOrNull),
        ],
        [
          "free_text",
          checked(sql`free_text IS NULL OR answer_id IS NULL`)(textOrNull),
        ],
        [
          "free_text_index",
          checked(sql`(free_text_index IS NULL) = (free_text IS NULL)`)(
            textOrNull,
          ),
        ],
        bookingRowColumn,
        ["unit_index", wholeNumberStartingAtZero],
        ["listing_id", wholeNumberStartingAtZero],
        ["parent_listing_id", wholeNumberStartingAtZero],
        ["package_group_id", wholeNumberStartingAtZero],
        ["start_at", textStartingAtNull],
        answerLevelColumn,
      ],
      indexes: [
        bookingAnswerIndex("idx_answers_at_booking_unique"),
        lineAnswerIndex("idx_line_answers_at_booking_unique"),
      ],
    },
  ],

  [
    "attendee_answers",
    {
      columns: [
        ["id", rowId],
        attendeeIdColumn,
        ["answer_id", wholeNumberOrNull],
        ["question_id", wholeNumberOrNull],
        ["string_id", wholeNumberOrNull],
        bookingRowColumn,
        // The ticket of the line, from 0. A question for each line, and an
        // answer to the whole booking, keep 0.
        ["unit_index", wholeNumberStartingAtZero],
      ],
      indexes: [
        plainIndex("idx_attendee_answers_attendee_id", "attendee_id"),
        {
          columns: ["booking_row_id"],
          name: "idx_attendee_answers_booking_row_id",
          where: sql`booking_row_id IS NOT NULL`,
        },
        plainIndex("idx_attendee_answers_answer_id", "answer_id"),
        plainIndex("idx_attendee_answers_question_id", "question_id"),
        plainIndex("idx_attendee_answers_string_id", "string_id"),
        uniqueIndex("idx_attendee_answers_unique", "attendee_id", "answer_id"),
        bookingAnswerIndex("idx_attendee_string_answers_unique"),
        lineAnswerIndex("idx_attendee_line_answers_unique"),
      ],
    },
  ],

  [
    // Notes the operator sees on a record, named by which kind of record they
    // are about (`entity_type`) and which one (`entity_id`). `note` is always
    // stored encrypted — a `system` note (auto-generated, e.g. the
    // refunded-but-stored booking warning) with the symmetric DB_ENCRYPTION_KEY
    // so a key-less system path can both write and read it back, an `owner` note
    // (operator-authored) with the owner public key so only the owner can read
    // it. System notes are kept PII-free by convention. No FKs — each record's
    // delete path prunes these rows explicitly.
    "system_notes",
    {
      columns: [
        ["id", rowId],
        // The kinds come from NOTE_ENTITIES, so the stored values and the ones
        // the code accepts cannot drift apart.
        ["entity_type", oneOf("entity_type", NOTE_ENTITIES)(text)],
        ["entity_id", wholeNumber],
        ["type", oneOf("type", SYSTEM_NOTE_TYPES)(defaulted(text, "system"))],
        ["note", text],
        [
          "system_name",
          checked(
            sql`system_name IS NULL OR (type = 'system' AND system_name GLOB 'system-note:1:?*')`,
          )(textOrNull),
        ],
        ["created", text],
      ],
      indexes: [
        plainIndex("idx_system_notes_entity", "entity_type", "entity_id"),
        uniqueIndex(
          "idx_system_notes_named_unique",
          "entity_type",
          "entity_id",
          "system_name",
        ),
      ],
    },
  ],
]);
/* jscpd:ignore-end */
