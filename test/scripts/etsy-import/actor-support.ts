/** Shared test helpers for actors the Etsy import calls synchronously. */

export const answer = (items: unknown, status = 201): Response =>
  new Response(JSON.stringify(items), { status });

/** A fetch that answers one dataset and keeps the request it received. */
export const captureAnswer = (items: unknown) => {
  let sent: { body?: string; url: string } | undefined; // single-assignment-ignore: The fake captures the one request.
  const fetch = (url: string | URL | Request, init?: RequestInit) => {
    sent = { body: String(init?.body), url: String(url) };
    return Promise.resolve(answer(items));
  };
  return {
    fetch: fetch as typeof fetch,
    sent: () => sent,
  };
};
