import type { SessionMetadata } from "#payment/index.ts";
import { extractSessionMetadata } from "#shared/session/metadata.ts";

/** Every required metadata field blank, derived from the production table. */
export const blankMetadata: SessionMetadata = extractSessionMetadata({});
