import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** A running loopback HTTP server with its assigned port and shutdown hook. */
export interface LoopbackServer {
  close: () => Promise<void>;
  port: number;
}

/** Boot a tiny loopback HTTP server on an ephemeral local port. */
export const startLoopbackServer = (
  handler: RequestListener,
): Promise<LoopbackServer> =>
  new Promise((resolve, reject) => {
    const server: Server = createServer(handler);
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
        port: address.port,
      });
    });
  });
