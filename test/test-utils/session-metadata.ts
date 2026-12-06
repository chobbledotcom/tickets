import type { SessionMetadata } from "#shared/payments.ts";
import { extractSessionMetadata } from "#shared/session-metadata.ts";

/** Every required metadata field blank, derived from the production table. */
export const blankMetadata: SessionMetadata = extractSessionMetadata({});
