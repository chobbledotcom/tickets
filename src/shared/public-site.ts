import { settingsRead } from "#db/settings/read.ts";
import { loginRedirect } from "#routes/response.ts";

/** Run a public-site route only while the Site feature is enabled. */
export const requirePublicSite = <T>(run: () => T): T | Response =>
  settingsRead.features.site ? run() : loginRedirect("/admin/login");
