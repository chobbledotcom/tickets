import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import {
  handleLedgerEntryAddGet,
  handleLedgerEntryAddPost,
  handleLedgerEntryDeletePost,
  handleLedgerEntryEditGet,
  handleLedgerEntryEditPost,
} from "./entries.ts";
import { handleLedgerGet } from "./page.ts";
import { handleAccountStatementGet } from "./statements.ts";

export const adminHandlers = defineAdminRoutes({
  "GET /admin/ledger": handleLedgerGet,
  "GET /admin/ledger/:type/:ref": handleAccountStatementGet,
  "GET /admin/ledger/:type/:ref/add": handleLedgerEntryAddGet,
  "GET /admin/ledger/entries/:id/edit": handleLedgerEntryEditGet,
  "POST /admin/ledger/:type/:ref/add": handleLedgerEntryAddPost,
  "POST /admin/ledger/entries/:id/delete": handleLedgerEntryDeletePost,
  "POST /admin/ledger/entries/:id/edit": handleLedgerEntryEditPost,
});
