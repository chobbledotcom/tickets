import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-12-15_note_entities_stock",
  "Let notes be about stock items and stock locations, as well as attendees, groups, and listings",
  async ({ recreateTable }) => {
    // The system_notes CHECK is built from NOTE_ENTITIES, so an existing
    // database still carries the three-kind CHECK. SQLite cannot relax a
    // CHECK in place — rebuild from SCHEMA, which now names all five kinds.
    await recreateTable("system_notes");
  },
);
