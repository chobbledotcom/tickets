// effects: pure
const redirectTo = (location: string): Response =>
  new Response(null, { headers: { location }, status: 302 });

/** Send the desktop window to setup first, then to login on later launches. */
export const createDesktopHandler =
  <Info>(
    handleRequest: (request: Request, info: Info) => Promise<Response>,
  ): ((request: Request, info: Info) => Promise<Response>) =>
  async (request, info) => {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/") {
      return await handleRequest(request, info);
    }

    const setupUrl = new URL(`/setup/${url.search}`, url.origin);
    const setupResponse = await handleRequest(
      new Request(setupUrl, request),
      info,
    );
    if (setupResponse.status === 200) return redirectTo("/setup/");
    if (
      setupResponse.status === 302 &&
      setupResponse.headers.get("location") === "/"
    ) {
      return redirectTo("/admin/login");
    }
    return setupResponse;
  };
