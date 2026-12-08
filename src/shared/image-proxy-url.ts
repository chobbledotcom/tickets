// effects: pure
/** Images are encrypted at rest, so browsers load them through this route. */
/* jscpd:ignore-start -- one-line template string coincidence */
export const getImageProxyUrl = (filename: string): string =>
  `/image/${filename}`;
/* jscpd:ignore-end */
