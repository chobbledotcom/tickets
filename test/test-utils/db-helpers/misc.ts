import { assertExists, assertStringIncludes } from "@std/assert";
import type { NewsPostWriteInput } from "#features/news/db.ts";
import type { SitePageWriteInput } from "#features/site-pages/db.ts";
import { requireValue } from "#shared/required-value.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import type { NewsPost, SitePage } from "#types";

export const createTestInvite = async (
  username: string,
  adminLevel = "manager",
): Promise<{ inviteCode: string; cookie: string; csrfToken: string }> => {
  const { getTestSession } = await import("#test-utils/session.ts");
  const { cookie, csrfToken } = await getTestSession();
  const inviteResponse = await awaitTestRequest("/admin/users", {
    cookie,
    data: { adminLevel, csrfToken, username },
  });
  const location = requireValue(
    inviteResponse.headers.get("location"),
    `Failed to create invite for ${username}: ${inviteResponse.status}`,
  );
  const url = new URL(location, "http://localhost");
  const inviteLink = requireValue(
    url.searchParams.get("invite"),
    `Failed to create invite for ${username}: ${inviteResponse.status} ${location}`,
  );
  const codeMatch = requireValue(
    inviteLink.match(/\/join\/([A-Za-z0-9_-]+)/),
    `Failed to create invite for ${username}: ${inviteResponse.status} ${location}`,
  );
  const inviteCode = requireValue(
    codeMatch[1],
    `Failed to create invite for ${username}: ${inviteResponse.status} ${location}`,
  );
  return { cookie, csrfToken, inviteCode };
};

const verifyAdminPassword = async (
  password: string,
): Promise<string | null> => {
  const { expect } = await import("@std/expect");
  const { getUserByUsername, verifyUserPassword } = await import(
    "#db/users.ts"
  );
  const { TEST_ADMIN_USERNAME } = await import("#test-utils/internal.ts");
  const user = await getUserByUsername(TEST_ADMIN_USERNAME);
  expect(user).not.toBeNull();
  return verifyUserPassword(user!, password);
};

/** Assert that the admin password can be verified against the stored hash,
 *  and that the hash uses the pbkdf2 scheme. Shared by the users-db and auth
 *  tests which both verify this same invariant. */
export const assertAdminPasswordVerifies = async (): Promise<void> => {
  const { expect } = await import("@std/expect");
  const { TEST_ADMIN_PASSWORD } = await import("#test-utils/internal.ts");
  const result = await verifyAdminPassword(TEST_ADMIN_PASSWORD);
  expect(result).toBeTruthy();
  assertExists(result);
  assertStringIncludes(result, "pbkdf2:");
};

/** Assert that verifyUserPassword returns null for an incorrect password. */
export const assertAdminPasswordRejects = async (): Promise<void> => {
  const { expect } = await import("@std/expect");
  expect(await verifyAdminPassword("wrongpassword")).toBeNull();
};

/** Create a site page directly at the DB layer (the admin create flow has its
 * own suite). The blind index is computed inside `createSitePage` from the
 * slug, so tests never hand-roll it. */
export const createTestSitePage = async (
  slug: string,
  extra: Partial<Omit<SitePageWriteInput, "slug">> = {},
): Promise<SitePage> => {
  const { createSitePage } = await import("#features/site-pages/db.ts");
  const result = await createSitePage({
    content: extra.content ?? "",
    hidden: extra.hidden ?? false,
    metaDescription: extra.metaDescription ?? "",
    metaTitle: extra.metaTitle ?? "",
    name: extra.name ?? `Page ${slug}`,
    slug,
  });
  if (!result.ok) throw new Error(`site page slug is already used: ${slug}`);
  return result.value;
};

/** Create a news post directly at the DB layer (the admin create flow has its
 * own suite). `created` is stamped by the column default. */
export const createTestNewsPost = async (
  name: string,
  extra: Partial<Omit<NewsPostWriteInput, "name">> & { created?: string } = {},
): Promise<NewsPost> => {
  const { createNewsPost } = await import("#features/news/db.ts");
  return createNewsPost({
    content: extra.content ?? "",
    ...(extra.created !== undefined ? { created: extra.created } : {}),
    metaDescription: extra.metaDescription ?? "",
    metaTitle: extra.metaTitle ?? "",
    name,
    snippet: extra.snippet ?? "",
  });
};
