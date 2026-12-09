/**
 * Read one small JSON pointer from the public CDN. A missing or unreadable
 * pointer is a miss, because recording or resolving again is always correct
 * and only the wait is lost.
 */

export const readCdnPointer = async <T>(
  fetcher: typeof fetch,
  url: string,
  parse: (input: unknown) => T,
  label: string,
): Promise<T | null> => {
  const response = await fetcher(url);
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  return await response
    .json()
    .then(parse)
    .catch((error: unknown) => {
      console.warn(`${label}: ignoring the unusable pointer at ${url}`, error);
      return null;
    });
};
