// effects: pure
import {
  type AdminDestinationId,
  adminDestination,
  adminRouteOpen,
} from "#shared/admin-surface/index.ts";
import { normalizePath } from "#shared/path.ts";
import { siteMode } from "#shared/read-only-mode.ts";
import { readOnlyBlock } from "./read-only.ts";

/** The site gate only. The caller still checks the role and the record. */
export const siteAllowsAction = (
  target: string,
  method: "GET" | "POST",
): boolean => {
  const mode = siteMode();
  if (mode === "normal") return true;
  const path = normalizePath(new URL(target, "http://localhost").pathname);
  return readOnlyBlock(path, method, mode) === null;
};

/** A control for a whole table can check its destination without a row id. */
export const siteAllowsAdminPost = (id: AdminDestinationId): boolean =>
  adminRouteOpen(adminDestination(id), siteMode(), "POST");
