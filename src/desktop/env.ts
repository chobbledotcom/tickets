// effects: pure
import { getRandomBytes, toBase64 } from "#crypto/utils.ts";

export interface DesktopEnvReader {
  get(name: string): string | undefined;
}

export interface DesktopKeyFiles {
  ensurePrivateDir(path: string): void;
  isAlreadyExists(error: unknown): boolean;
  readTextFileSync(path: string): string;
  writePrivateNewFile(path: string, data: string): void;
}

export interface DesktopEnvRuntime {
  env: DesktopEnvReader;
  files: DesktopKeyFiles;
  os: string;
}

const ENCRYPTION_KEY_BYTES = 32;
const WINDOWS_DRIVE = /^[A-Za-z]:$/;

const nonEmptyEnv = (
  env: DesktopEnvReader,
  name: string,
): string | undefined => {
  const value = env.get(name);
  return value && value.length > 0 ? value : undefined;
};

const requireEnvVar = (env: DesktopEnvReader, name: string): string => {
  const value = nonEmptyEnv(env, name);
  if (!value) {
    throw new Error(`Cannot locate desktop data directory: set ${name}`);
  }
  return value;
};

const joinDesktopPath = (dir: string, leaf: string, os: string): string =>
  os === "windows" ? `${dir}\\${leaf}` : `${dir}/${leaf}`;

/** Return the per-user folder for persistent local desktop app data. */
export const desktopDataDir = (os: string, env: DesktopEnvReader): string => {
  if (os === "darwin") {
    return `${requireEnvVar(env, "HOME")}/Library/Application Support/tickets`;
  }
  if (os === "windows") {
    const base =
      nonEmptyEnv(env, "LOCALAPPDATA") ?? nonEmptyEnv(env, "APPDATA");
    if (!base) {
      throw new Error(
        "Cannot locate desktop data directory: set LOCALAPPDATA or APPDATA",
      );
    }
    return `${base}\\tickets`;
  }
  const base =
    nonEmptyEnv(env, "XDG_DATA_HOME") ??
    `${requireEnvVar(env, "HOME")}/.local/share`;
  return `${base}/tickets`;
};

const encodePathSegment = (segment: string, index: number): string =>
  index === 0 && WINDOWS_DRIVE.test(segment)
    ? segment
    : encodeURIComponent(segment);

/** Format a local path as a libsql file URL without a leading Windows slash. */
export const toLibsqlFileUrl = (filePath: string): string => {
  const segments = filePath.replaceAll("\\", "/").split("/");
  return `file:${segments.map(encodePathSegment).join("/")}`;
};

const loadOrCreateDesktopKey = (
  keyPath: string,
  files: DesktopKeyFiles,
): string => {
  const generated = toBase64(getRandomBytes(ENCRYPTION_KEY_BYTES));
  try {
    files.writePrivateNewFile(keyPath, generated);
    return generated;
  } catch (error) {
    // Another launch created the key first. Read that key instead.
    if (!files.isAlreadyExists(error)) throw error;
    return files.readTextFileSync(keyPath).trim();
  }
};

const databaseDefaults = (
  dataDir: string,
  runtime: DesktopEnvRuntime,
): Record<string, string> => {
  if (runtime.env.get("DB_URL") !== undefined) return {};
  runtime.files.ensurePrivateDir(dataDir);
  const dbUrl = toLibsqlFileUrl(
    joinDesktopPath(dataDir, "tickets.db", runtime.os),
  );
  if (runtime.env.get("DB_ENCRYPTION_KEY") !== undefined) {
    return { DB_URL: dbUrl };
  }
  const keyPath = joinDesktopPath(dataDir, "desktop.key", runtime.os);
  return {
    DB_ENCRYPTION_KEY: loadOrCreateDesktopKey(keyPath, runtime.files),
    DB_URL: dbUrl,
  };
};

/** Compute default database, key, and local storage variables when unset. */
export const resolveDesktopEnvironment = (
  runtime: DesktopEnvRuntime,
): Record<string, string> => {
  const dbUrl = runtime.env.get("DB_URL");
  const storagePath = runtime.env.get("LOCAL_STORAGE_PATH");
  if (dbUrl !== undefined && storagePath !== undefined) return {};
  const dataDir = desktopDataDir(runtime.os, runtime.env);
  return {
    ...databaseDefaults(dataDir, runtime),
    ...(storagePath === undefined
      ? { LOCAL_STORAGE_PATH: joinDesktopPath(dataDir, "storage", runtime.os) }
      : {}),
  };
};
