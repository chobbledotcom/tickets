import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  type DesktopEnvReader,
  type DesktopKeyFiles,
  desktopDataDir,
  resolveDesktopEnvironment,
  toLibsqlFileUrl,
} from "#src/desktop/env.ts";

class ExistingFileError extends Error {}

const envOf = (
  values: Record<string, string | undefined>,
): DesktopEnvReader => ({
  get: (name) => values[name],
});

const stubFiles = (
  overrides: Partial<DesktopKeyFiles> = {},
): DesktopKeyFiles => ({
  ensurePrivateDir: () => {},
  isAlreadyExists: (error) => error instanceof ExistingFileError,
  readTextFileSync: () => "",
  writePrivateNewFile: () => {},
  ...overrides,
});

describe("desktop environment defaults", () => {
  it("resolves per-user data folders for macOS, Windows, and Linux", () => {
    expect(desktopDataDir("darwin", envOf({ HOME: "/Users/ada" }))).toBe(
      "/Users/ada/Library/Application Support/tickets",
    );
    expect(
      desktopDataDir(
        "windows",
        envOf({
          APPDATA: "C:\\Users\\Ada\\AppData\\Roaming",
          LOCALAPPDATA: "C:\\Users\\Ada\\AppData\\Local",
        }),
      ),
    ).toBe("C:\\Users\\Ada\\AppData\\Local\\tickets");
    expect(
      desktopDataDir(
        "windows",
        envOf({ APPDATA: "C:\\Users\\Ada\\AppData\\Roaming" }),
      ),
    ).toBe("C:\\Users\\Ada\\AppData\\Roaming\\tickets");
    expect(
      desktopDataDir(
        "linux",
        envOf({ HOME: "/home/ada", XDG_DATA_HOME: "/srv/data" }),
      ),
    ).toBe("/srv/data/tickets");
    expect(desktopDataDir("linux", envOf({ HOME: "/home/ada" }))).toBe(
      "/home/ada/.local/share/tickets",
    );
  });

  it("throws when the host environment names no user data folder", () => {
    expect(() => desktopDataDir("darwin", envOf({}))).toThrow(
      "Cannot locate desktop data directory: set HOME",
    );
    expect(() => desktopDataDir("linux", envOf({ HOME: "" }))).toThrow(
      "Cannot locate desktop data directory: set HOME",
    );
    expect(() => desktopDataDir("windows", envOf({}))).toThrow(
      "Cannot locate desktop data directory: set LOCALAPPDATA or APPDATA",
    );
  });

  it("encodes local paths for libsql without breaking Windows drive letters", () => {
    expect(
      toLibsqlFileUrl(
        "/Users/ada/Library/Application Support/tickets/tickets.db",
      ),
    ).toBe("file:/Users/ada/Library/Application%20Support/tickets/tickets.db");
    expect(toLibsqlFileUrl("/tmp/dir #1/a?b.db")).toBe(
      "file:/tmp/dir%20%231/a%3Fb.db",
    );
    expect(
      toLibsqlFileUrl("C:\\Users\\Ada\\AppData\\Local\\tickets\\tickets.db"),
    ).toBe("file:C:/Users/Ada/AppData/Local/tickets/tickets.db");
  });

  it("creates a private key and defaults database and storage paths when unset", () => {
    const ensurePrivateDir = spy((_path: string) => {});
    const writePrivateNewFile = spy((_path: string, _data: string) => {});
    const defaults = resolveDesktopEnvironment({
      env: envOf({ XDG_DATA_HOME: "/data" }),
      files: stubFiles({ ensurePrivateDir, writePrivateNewFile }),
      os: "linux",
    });

    expect(ensurePrivateDir.calls.map((call) => call.args)).toEqual([
      ["/data/tickets"],
    ]);
    const writeCall = writePrivateNewFile.calls[0];
    expect(writeCall?.args[0]).toBe("/data/tickets/desktop.key");
    const key = writeCall?.args[1] ?? "";
    expect(Uint8Array.fromBase64(key).byteLength).toBe(32);
    expect(defaults).toEqual({
      DB_ENCRYPTION_KEY: key,
      DB_URL: "file:/data/tickets/tickets.db",
      LOCAL_STORAGE_PATH: "/data/tickets/storage",
    });
  });

  it("reuses an existing desktop key file when creation reports it exists", () => {
    const readTextFileSync = spy((_path: string) => "  saved-key-value\n");
    const defaults = resolveDesktopEnvironment({
      env: envOf({ LOCALAPPDATA: "C:\\Users\\Ada\\AppData\\Local" }),
      files: stubFiles({
        readTextFileSync,
        writePrivateNewFile: () => {
          throw new ExistingFileError("exists");
        },
      }),
      os: "windows",
    });

    expect(readTextFileSync.calls.map((call) => call.args)).toEqual([
      ["C:\\Users\\Ada\\AppData\\Local\\tickets\\desktop.key"],
    ]);
    expect(defaults).toEqual({
      DB_ENCRYPTION_KEY: "saved-key-value",
      DB_URL: "file:C:/Users/Ada/AppData/Local/tickets/tickets.db",
      LOCAL_STORAGE_PATH: "C:\\Users\\Ada\\AppData\\Local\\tickets\\storage",
    });
  });

  it("rethrows unexpected errors while writing the desktop key file", () => {
    const files = stubFiles({
      writePrivateNewFile: () => {
        throw new Error("disk full");
      },
    });

    expect(() =>
      resolveDesktopEnvironment({
        env: envOf({ XDG_DATA_HOME: "/data" }),
        files,
        os: "linux",
      }),
    ).toThrow("disk full");
  });

  it("leaves caller-provided database, key, and storage values untouched", () => {
    const writePrivateNewFile = spy(() => {});
    const files = stubFiles({ writePrivateNewFile });

    expect(
      resolveDesktopEnvironment({
        env: envOf({
          DB_URL: "libsql://example.turso.io",
          XDG_DATA_HOME: "/data",
        }),
        files,
        os: "linux",
      }),
    ).toEqual({ LOCAL_STORAGE_PATH: "/data/tickets/storage" });

    expect(
      resolveDesktopEnvironment({
        env: envOf({
          DB_ENCRYPTION_KEY: "caller-key",
          LOCAL_STORAGE_PATH: "",
          XDG_DATA_HOME: "/data",
        }),
        files,
        os: "linux",
      }),
    ).toEqual({ DB_URL: "file:/data/tickets/tickets.db" });

    expect(
      resolveDesktopEnvironment({
        env: envOf({ DB_URL: "", LOCAL_STORAGE_PATH: "/uploads" }),
        files: stubFiles({
          ensurePrivateDir: () => {
            throw new Error("must not touch filesystem");
          },
        }),
        os: "linux",
      }),
    ).toEqual({});
    expect(writePrivateNewFile.calls).toHaveLength(0);
  });
});
