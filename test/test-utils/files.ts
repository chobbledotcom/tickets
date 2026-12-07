export const pathExists = async (path: string): Promise<boolean> => {
  try {
    await Deno.stat(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
};

export const directoryNames = async (path: string): Promise<string[]> =>
  (await Array.fromAsync(Deno.readDir(path))).map((entry) => entry.name).sort();

export interface TempPath extends Disposable {
  dispose(): void;
  path: string;
}

const tempPath = (path: string, recursive: boolean): TempPath => {
  const state = { active: true };
  const dispose = (): void => {
    if (!state.active) return;
    state.active = false;
    Deno.removeSync(path, { recursive });
  };
  return { dispose, path, [Symbol.dispose]: dispose };
};

export const tempDir = (options?: Deno.MakeTempOptions): TempPath =>
  tempPath(Deno.makeTempDirSync(options), true);

export const tempFile = (options?: Deno.MakeTempOptions): TempPath =>
  tempPath(Deno.makeTempFileSync(options), false);

const withTempPath =
  (create: (options?: Deno.MakeTempOptions) => TempPath) =>
  async <Result>(
    run: (path: string) => Result | Promise<Result>,
    options?: Deno.MakeTempOptions,
  ): Promise<Result> => {
    using temp = create(options);
    return await run(temp.path);
  };

export const withTempDir = withTempPath(tempDir);

export const withTempFile = withTempPath(tempFile);
