import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { importEntry } from "#test-utils/entry.ts";
import { withEnv } from "#test-utils/env.ts";

const VALID_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

const withBrowserWindow = async <T>(
  ctor: unknown,
  run: () => Promise<T>,
): Promise<T> => {
  const previous = Object.getOwnPropertyDescriptor(Deno, "BrowserWindow");
  Object.defineProperty(Deno, "BrowserWindow", {
    configurable: true,
    value: ctor,
    writable: true,
  });
  try {
    return await run();
  } finally {
    if (previous) {
      Object.defineProperty(Deno, "BrowserWindow", previous);
    } else {
      Reflect.deleteProperty(Deno, "BrowserWindow");
    }
  }
};

it("the desktop entry loads desktop defaults, binds the window, and listens on loopback", async () => {
  const xdg = await Deno.makeTempDir();
  const dataDir = `${xdg}/tickets`;
  await Deno.mkdir(dataDir, { recursive: true });
  await Deno.writeTextFile(`${dataDir}/desktop.key`, `${VALID_KEY}\n`);
  const bound = spy((_name: string) => {});
  class FakeBrowserWindow {
    bind(name: string): void {
      bound(name);
    }
    navigate(): void {}
  }

  try {
    using _env = withEnv({
      DB_ENCRYPTION_KEY: undefined,
      DB_URL: undefined,
      LOCAL_STORAGE_PATH: undefined,
      XDG_DATA_HOME: xdg,
    });
    const calls = await withBrowserWindow(FakeBrowserWindow, () =>
      importEntry("#src/desktop.ts", "serves"),
    );

    expect(Deno.env.get("DB_URL")).toBe(`file:${dataDir}/tickets.db`);
    expect(Deno.env.get("DB_ENCRYPTION_KEY")).toBe(VALID_KEY);
    expect(Deno.env.get("LOCAL_STORAGE_PATH")).toBe(`${dataDir}/storage`);
    expect(bound.calls.map((call) => call.args)).toEqual([["openWindow"]]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toEqual({ hostname: "127.0.0.1" });
    expect(typeof calls[0]?.[1]).toBe("function");
  } finally {
    await Deno.remove(xdg, { recursive: true });
  }
});

it("the desktop entry writes a mode-0600 key inside a mode-0700 data folder on first launch", async () => {
  const xdg = await Deno.makeTempDir();
  const dataDir = `${xdg}/tickets`;
  class FakeBrowserWindow {
    bind(): void {}
    navigate(): void {}
  }

  try {
    using _env = withEnv({
      DB_ENCRYPTION_KEY: undefined,
      DB_URL: undefined,
      LOCAL_STORAGE_PATH: undefined,
      XDG_DATA_HOME: xdg,
    });
    await withBrowserWindow(FakeBrowserWindow, () =>
      importEntry("#src/desktop.ts", "first-launch"),
    );

    const dirInfo = await Deno.stat(dataDir);
    const keyInfo = await Deno.stat(`${dataDir}/desktop.key`);
    expect((dirInfo.mode ?? 0) & 0o777).toBe(0o700);
    expect((keyInfo.mode ?? 0) & 0o777).toBe(0o600);
  } finally {
    await Deno.remove(xdg, { recursive: true });
  }
});

it("the desktop entry refuses to start outside the desktop runtime", async () => {
  using _env = withEnv({
    DB_ENCRYPTION_KEY: VALID_KEY,
    DB_URL: "file:./local.db",
    LOCAL_STORAGE_PATH: ".storage",
  });

  await expect(
    withBrowserWindow(undefined, () =>
      importEntry("#src/desktop.ts", "missing-window"),
    ),
  ).rejects.toThrow("Deno.BrowserWindow requires the desktop runtime");
});
