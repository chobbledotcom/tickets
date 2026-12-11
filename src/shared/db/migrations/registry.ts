// effects: pure
import { RECENT_IDS } from "./registry-recent.ts";
import { IDS_THROUGH_JULY } from "./registry-through-july.ts";

/** The boot probe needs the IDs but not the migration modules. */
export const MIGRATION_IDS: string[] = [...IDS_THROUGH_JULY, ...RECENT_IDS];
