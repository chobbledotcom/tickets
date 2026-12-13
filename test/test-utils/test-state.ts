import { loadMigrations } from "#db/migrations/context.ts";
import { tables } from "#db/select/tables.ts";
import { insertInto } from "#db/write.ts";
/**
 * Run-scoped test state: the golden schema database plus the completed
 * site-setup rows (settings, users, admin session) that DB tests start from.
 *
 * Building this state is expensive — 100+ CREATE statements, ~80 migration
 * modules, a password hash, an RSA keypair, key wrapping — and module state is
 * per test file (each file runs in its own isolate), so without sharing, every
 * DB-using test file rebuilds all of it. The test harness therefore builds it
 * once per run (`writeTestState`, called from scripts/test-harness.ts) into a
 * directory exported as TICKETS_TEST_STATE_DIR; every test isolate then seeds
 * itself from that directory for the cost of a file copy and one JSON read.
 * Without the env var — a bare `deno test` on a single file — the same
 * builders run in-isolate on first use, exactly as they always have.
 *
 * Note for mutation testing: the harness builds this state before any mutant
 * is applied, so the mutation runner drops TICKETS_TEST_STATE_DIR for mutants
 * in any file this module's import graph includes (see
 * scripts/mutation/state-graph.ts). Direct tests run without the stale state.
 * If the mutant survives, the runner builds one fresh state from the mutant and
 * shares it across all integration-test batches.
 */

import { join } from "node:path";
import * as v from "valibot";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import {
  attendeeStatuses,
  ensureDefaultAttendeeStatus,
} from "#db/attendee-statuses.ts";
import { executeScript, getDb, setDb } from "#db/client.ts";
import { TRIGGERS } from "#db/migrations/schema/triggers.ts";
import { SCHEMA_MIGRATIONS_TABLE } from "#db/migrations/schema/version.ts";
import { fullSchemaCreateStatements } from "#db/migrations/schema-sql.ts";
import { LATEST_UPDATE, SCHEMA_HASH } from "#db/migrations.ts";
import { INSTALL_CONTENT_REVISION } from "#db/revision-sql.ts";
import { ALL_SETTINGS_KEYS, settings } from "#db/settings.ts";
import { type SqlStatement, sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { lazyRef, once } from "#fp";
import { signCsrfToken } from "#shared/csrf.ts";
import { createTestDbClient } from "#test-utils/db-client.ts";
import { setupTestEncryptionKey, withEnv } from "#test-utils/env.ts";
import {
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import {
  createTrackedTestDbFile,
  DB_FILE_SUFFIXES,
} from "#test-utils/temp-db-files.ts";
import { TEST_STATE_DIR_ENV } from "#test-utils/test-state-env.ts";

const GOLDEN_DB_FILE = "golden.db";
const STATE_JSON_FILE = "state.json";

// The captured rows are one valibot schema each: the schema shapes the rows
// as they come off the ceremony's database, types the replay (no casts), and
// validates state.json — a file written by one process and read by another,
// so a real boundary.

/** A column value that `encrypt()` wrote. */
const EncryptedSchema = v.custom<EnvKeyEncrypted>(
  (value) => typeof value === "string" && value.startsWith("enc:1:"),
);
const SettingsRowSchema = v.object({ key: v.string(), value: v.string() });

/* jscpd:ignore-start -- static Valibot row schema for state assertions */
const UserRowSchema = v.object({
  adminLevel: EncryptedSchema,
  id: v.number(),
  inviteCodeHash: v.nullable(v.string()),
  inviteExpiry: v.nullable(v.string()),
  inviteWrappedDataKey: v.nullable(v.string()),
  kekVersion: v.number(),
  passwordHash: v.string(),
  usernameHash: EncryptedSchema,
  usernameIndex: v.string(),
  wrappedDataKey: v.nullable(v.string()),
});
/* jscpd:ignore-end */

const AdminSessionRowSchema = v.object({
  csrfToken: v.string(),
  expires: v.number(),
  token: v.string(),
  userId: v.nullable(v.number()),
  wrappedDataKey: v.nullable(v.string()),
});

/**
 * Everything the initial site-setup ceremony produced, captured so it can be
 * replayed into a fresh per-test database instead of re-running the ceremony.
 */
const SetupStateSchema = v.object({
  country: v.string(),
  session: v.object({
    cookie: v.string(),
    sessionRow: AdminSessionRowSchema,
  }),
  settings: v.array(SettingsRowSchema),
  users: v.array(UserRowSchema),
});

export type SetupState = v.InferOutput<typeof SetupStateSchema>;

// The setup state the current isolate last replayed (or built). Cleared by
// invalidateTestDbCache so a test can force the next fixture through the real
// ceremony.
export const [getSetupState, setSetupState] = lazyRef<SetupState | null>(
  () => null,
);

// Once a test explicitly invalidates, the run-wide snapshot must not quietly
// re-seed the very state the test wanted rebuilt from scratch.
const [isSnapshotDisabled, setSnapshotDisabled] = lazyRef<boolean>(() => false);

export const invalidateTestDbCache = (): void => {
  setSetupState(null);
  setSnapshotDisabled(true);
};

// Lazy (and cached): the migration modules are only needed to stamp a fresh
// schema, so isolates seeded from the run-wide snapshot never load them.
const buildTestSchemaStatements = once(async (): Promise<SqlStatement[]> => {
  const migrations = await loadMigrations();
  return [
    ...fullSchemaCreateStatements(),
    ...TRIGGERS.map((trigger) => trigger.sql),
    INSTALL_CONTENT_REVISION,
    sql`INSERT OR REPLACE INTO settings (key, value) VALUES ('latest_db_update', ${sqlLiteral(LATEST_UPDATE)})`,
    sql`INSERT OR REPLACE INTO settings (key, value) VALUES ('db_schema_hash', ${sqlLiteral(SCHEMA_HASH)})`,
    ...migrations.map(
      (migration) =>
        sql`INSERT OR REPLACE INTO ${sqlName(SCHEMA_MIGRATIONS_TABLE)} (id, description, applied_at) VALUES (${sqlLiteral(migration.id)}, ${sqlLiteral(migration.description)}, '2026-01-01T00:00:00.000Z')`,
    ),
  ];
});

/** Build the full test schema plus the default attendee status into `path`. */
const createGoldenDbAt = async (path: string): Promise<void> => {
  const client = await createTestDbClient(path);
  setDb(client);
  await executeScript(await buildTestSchemaStatements());
  await ensureDefaultAttendeeStatus();
  attendeeStatuses.invalidate();
  client.close();
  setDb(null);
};

/**
 * Parse and validate a state.json. The file is written by this same module
 * earlier in the run, so a bad shape means the harness is broken — throw.
 */
const parseSetupState = (json: string): SetupState => {
  const parsed = v.safeParse(SetupStateSchema, JSON.parse(json));
  if (!parsed.success) {
    throw new Error(
      `Prebuilt test state is malformed — rebuild it (${TEST_STATE_DIR_ENV})`,
    );
  }
  return parsed.output;
};

/**
 * The run-wide prebuilt state, if the harness exported one. Read once per
 * isolate. An env var pointing at unreadable files is a harness bug and
 * throws — silently rebuilding per file would hide it as slowness.
 */
const readSnapshot = once(
  (): { goldenPath: string; state: SetupState } | null => {
    const dir = Deno.env.get(TEST_STATE_DIR_ENV);
    if (!dir) return null;
    const json = Deno.readTextFileSync(join(dir, STATE_JSON_FILE));
    return {
      goldenPath: join(dir, GOLDEN_DB_FILE),
      state: parseSetupState(json),
    };
  },
);

/**
 * Path of the golden DB every test copies its fresh database from: the
 * run-wide one when the harness prebuilt it, else built once per isolate.
 */
export const getOrCreateGoldenDb: () => Promise<string> = once(
  async (): Promise<string> => {
    const snapshot = readSnapshot();
    if (snapshot) return snapshot.goldenPath;
    const path = await createTrackedTestDbFile("-golden.db");
    await createGoldenDbAt(path);
    return path;
  },
);

/**
 * The setup state to replay for `country`: the isolate's last-used state when
 * it matches, else the run-wide snapshot — unless a test explicitly
 * invalidated, which pins the next fixture to the real ceremony.
 */
export const reusableSetupState = (country: string): SetupState | null => {
  const cached = getSetupState();
  if (cached && cached.country === country) return cached;
  if (isSnapshotDisabled()) return null;
  const snapshot = readSnapshot();
  return snapshot && snapshot.state.country === country ? snapshot.state : null;
};

/** Replay captured setup rows into the active (fresh) test database. One
 * batch, not N round-trips. */
export const replaySetupState = async (state: SetupState): Promise<void> => {
  await getDb().batch(
    [
      sql`DELETE FROM settings`,
      ...state.settings.map((row) => insertInto(tables.settings, row)),
      ...state.users.map((row) => insertInto(tables.users, row)),
    ],
    "write",
  );
  settings.invalidateCache();
  await settings.loadKeys(ALL_SETTINGS_KEYS);
  settings.setForTest({ timezone: "UTC" });
  setSetupState(state);
};

/** Log in the standard test admin directly (no HTTP), returning the session
 * cookie and a signed CSRF token. */
const createDirectAdminSession = async (): Promise<{
  cookie: string;
  csrfToken: string;
}> => {
  const { generateSecureToken } = await import("#crypto/utils.ts");
  const { deriveKEKFromPassword, unwrapKey, wrapKeyWithToken } = await import(
    "#crypto/keys.ts"
  );
  const { createSession: createDbSession } = await import("#db/sessions.ts");
  const { buildSessionCookie } = await import("#shared/cookies.ts");
  const { getUserByUsername, verifyUserPassword } = await import(
    "#db/users.ts"
  );
  const { nowMs } = await import("#shared/now.ts");

  // The ceremony (settings.setup.complete) created this owner with this exact
  // username, password, and a wrapped data key moments ago in this same
  // process, so the lookup, password check, and key unwrap cannot miss.
  const user = (await getUserByUsername(TEST_ADMIN_USERNAME))!;
  const ownerHash = (await verifyUserPassword(user, TEST_ADMIN_PASSWORD))!;
  const kek = await deriveKEKFromPassword(TEST_ADMIN_PASSWORD, ownerHash);
  const dataKey = await unwrapKey(user.wrappedDataKey!, kek);

  const token = generateSecureToken();
  const csrfToken = generateSecureToken();
  const expires = nowMs() + 24 * 60 * 60 * 1000;
  const wrappedDataKey = await wrapKeyWithToken(dataKey, token);
  await createDbSession(token, csrfToken, expires, wrappedDataKey, user.id);

  const cookie = buildSessionCookie(token);
  const signedCsrf = await signCsrfToken();
  return { cookie, csrfToken: signedCsrf };
};

/**
 * Run the real site-setup ceremony against the active test database and
 * capture everything it produced (settings rows, user rows, a live admin
 * session) as a replayable SetupState. Also returns the live session so the
 * calling test file can adopt it directly.
 */
export const runSetupCeremony = async (
  country: string,
): Promise<{
  state: SetupState;
  liveSession: { cookie: string; csrfToken: string };
}> => {
  await settings.setup.complete(
    TEST_ADMIN_USERNAME,
    TEST_ADMIN_PASSWORD,
    country,
  );
  await settings.loadKeys(ALL_SETTINGS_KEYS);
  settings.setForTest({ timezone: "UTC" });

  const settingsResult = await getDb().execute(
    sql`SELECT key, value FROM settings AS setting`,
  );
  const settingsRows = settingsResult.rows.map((row) =>
    v.parse(SettingsRowSchema, row),
  );
  const usersResult = await getDb().execute(
    sql`SELECT admin_level AS adminLevel, id,
            invite_code_hash AS inviteCodeHash, invite_expiry AS inviteExpiry,
            invite_wrapped_data_key AS inviteWrappedDataKey,
            kek_version AS kekVersion, password_hash AS passwordHash,
            username_hash AS usernameHash, username_index AS usernameIndex,
            wrapped_data_key AS wrappedDataKey
     FROM users AS user`,
  );
  const users = usersResult.rows.map((row) => v.parse(UserRowSchema, row));

  const liveSession = await createDirectAdminSession();
  const sessionsResult = await getDb().execute(
    sql`SELECT token, csrf_token AS csrfToken, expires,
            wrapped_data_key AS wrappedDataKey, user_id AS userId
     FROM sessions AS session LIMIT 1`,
  );
  const sessionRow = sessionsResult.rows[0];
  if (!sessionRow) {
    throw new Error("Setup ceremony left no session row to capture");
  }
  const session = {
    cookie: liveSession.cookie,
    sessionRow: v.parse(AdminSessionRowSchema, sessionRow),
  };

  return {
    liveSession,
    state: { country, session, settings: settingsRows, users },
  };
};

/**
 * Build the full run-wide test state into `dir`: the golden schema DB plus a
 * state.json of the completed setup ceremony. Called once per run by the test
 * harness, in the harness process, before any test spawns.
 */
export const writeTestState = async (dir: string): Promise<void> => {
  setupTestEncryptionKey();
  const goldenPath = join(dir, GOLDEN_DB_FILE);
  await createGoldenDbAt(goldenPath);

  // Run the ceremony on a scratch copy so the golden stays schema-only (it
  // also backs createTestDb fixtures that must start without any setup).
  const workPath = join(dir, "setup-work.db");
  await Deno.copyFile(goldenPath, workPath);
  using _env = withEnv({
    DB_URL: `file:${workPath}`,
    DISABLE_AGGREGATE_TRIGGERS_FOR_TEST: "1",
  });
  const client = await createTestDbClient(workPath);
  setDb(client);
  try {
    const { state } = await runSetupCeremony("GB");
    await Deno.writeTextFile(join(dir, STATE_JSON_FILE), JSON.stringify(state));
  } finally {
    setDb(null);
    client.close();
    for (const suffix of DB_FILE_SUFFIXES) {
      await Deno.remove(workPath + suffix).catch(() => {
        // scratch side-files may legitimately not exist
      });
    }
  }
};
