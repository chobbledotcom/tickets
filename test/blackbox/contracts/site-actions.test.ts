import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { readOnlyBlock } from "#features/app/read-only.ts";
import { normalizePath } from "#shared/path.ts";
import type { SiteMode } from "#shared/read-only-mode.ts";
import { createApp, inProcess, type Page } from "#test/blackbox/driver.ts";
import { READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeWithToken } from "#test-utils/db-helpers/attendees.ts";
import { withEnv } from "#test-utils/env.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

const modes = {
  normal: {},
  "read-only": READ_ONLY_ENV,
  updating: { ...READ_ONLY_ENV, UPDATE_IN_PROGRESS: "1" },
} satisfies Record<SiteMode, Record<string, string>>;

/** Check every local target, plus the actions that must not disappear. */
const checkPage = (mode: SiteMode, page: Page, expected: string[]) => {
  expect(page.status).toBe(200);
  const root = pageRoot(page);
  const controls = root.querySelectorAll("a[href], form[action]");
  const targets = [...controls].flatMap((control) => {
    const method = control.getAttribute("method")?.toUpperCase() ?? "GET";
    const target =
      control.getAttribute("action") ?? control.getAttribute("href");
    if (!target?.startsWith("/")) return [];
    const path = normalizePath(new URL(target, "http://localhost").pathname);
    const name = `${method} ${path}`;
    expect(readOnlyBlock(path, method, mode), name).toBeNull();
    return [name];
  });
  for (const name of expected) expect(targets).toContain(name);
};

describeWithEnv("site actions", { db: true, storage: "local" }, () => {
  for (const mode of ["normal", "read-only", "updating"] as const) {
    it(`offers the actions the owner can use in ${mode} mode`, async () => {
      const { listing, attendee, token } = await createTestAttendeeWithToken(
        "Alex",
        "alex@example.com",
      );
      const item = `/admin/listing/${listing.id}`;
      const edit = `${item}/edit`;
      const checkin = `${item}/attendee/${attendee.id}/checkin`;
      const app = createApp(inProcess);
      using _env = withEnv(modes[mode]);
      checkPage(mode, await app.get("/admin/"), ["POST /admin/login"]);
      await app.logIn();
      checkPage(mode, await app.get(item), [
        "GET /admin/logout",
        ...(mode === "normal" ? [`GET ${edit}`] : []),
      ]);
      const editor = await app.get(edit);
      if (mode === "normal") checkPage(mode, editor, [`POST ${edit}`]);
      else expect(editor.location).toBe("/read-only");
      const open = mode !== "updating";
      checkPage(
        mode,
        await app.get("/admin/backup"),
        open ? ["POST /admin/backup/create"] : [],
      );
      checkPage(
        mode,
        await app.get(`${item}/attendees`),
        open ? [`POST ${checkin}`] : [],
      );
      checkPage(
        mode,
        await app.get(`/checkin/${token}`),
        open ? [`POST ${checkin}`] : [],
      );
      checkPage(mode, await app.get("/admin/logout"), ["POST /admin/logout"]);
    });
  }
});
