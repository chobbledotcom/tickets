// effects: pure
/** Read a local file into bytes, or return null when the file does not exist. */
export const readFileOrNull = async (
  path: string,
): Promise<Uint8Array | null> => {
  try {
    return await Deno.readFile(path);
  } catch (error) {
    // Absence is a valid result for an optional local file.
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
};
