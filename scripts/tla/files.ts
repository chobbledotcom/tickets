import { join, parse, relative, resolve } from "node:path";
import { mapSequential } from "#fp";
import { directoryEntries } from "#scripts/walk-files.ts";

/** The checkout root is trusted. Reject links in each source path below it. */
export const assertNoSymlink = async (path: string): Promise<void> => {
  const absolute = resolve(path);
  const inside = relative(Deno.cwd(), absolute);
  const root =
    inside === ".." || inside.startsWith("../")
      ? parse(absolute).root
      : Deno.cwd();
  const parts = relative(root, absolute).split("/").filter(Boolean);
  for (const prefix of parts.map((_, index) =>
    join(root, ...parts.slice(0, index + 1)),
  )) {
    if ((await Deno.lstat(prefix)).isSymlink) {
      throw new Error(`A source path contains a symlink: ${path}`);
    }
  }
};

/** Reject symlinks in `path` and require the target to be a regular file. */
export const assertRegularFile = async (
  path: string,
  notFileMessage: string,
  stat: (path: string) => Promise<Pick<Deno.FileInfo, "isFile">> = Deno.lstat,
): Promise<void> => {
  await assertNoSymlink(path);
  if (!(await stat(path)).isFile) {
    throw new Error(`${notFileMessage}: ${path}`);
  }
};

const visitTlaSources = async (
  path: string,
  includeEnglish: boolean,
): Promise<string[]> => {
  const info = await Deno.lstat(path);
  if (info.isSymlink) throw new Error(`Symlink is not a TLA source: ${path}`);
  if (info.isDirectory) {
    return (
      await mapSequential((entry: Deno.DirEntry) =>
        visitTlaSources(join(path, entry.name), includeEnglish),
      )(await directoryEntries(path))
    ).flat();
  }
  const selected =
    path.endsWith(".tla") || (includeEnglish && path.endsWith(".model"));
  return info.isFile && selected ? [resolve(path)] : [];
};

/** Collect every selected TLA source. Empty input and skipped links are errors. */
export const collectTlaSources = async (
  inputs: readonly string[],
  includeEnglish = false,
): Promise<string[]> => {
  const found = (
    await mapSequential(async (input: string) => {
      await assertNoSymlink(input);
      return visitTlaSources(input, includeEnglish);
    })(inputs)
  ).flat();
  const files = new Set(found);
  if (files.size === 0) throw new Error("No TLA source inputs found.");
  return [...files].toSorted();
};
