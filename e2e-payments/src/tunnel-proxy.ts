/**
 * Local loopback HTTP forwarder that sits between one shared cloudflared
 * quick tunnel and each scenario's fresh ephemeral app server.
 *
 * While idle (between scenarios and during initial tunnel startup), it answers
 * `GET /health` with 200 so cloudflared routing can be verified, and rejects
 * every other path with 503 so stray traffic never crosses scenarios. While
 * attached, every request — including `/health` — forwards verbatim with its
 * original Host header, signature headers, raw body, status, and cookies.
 */

import {
  createServer,
  type IncomingMessage,
  request,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** Handle for the local forwarder backing a shared tunnel. */
export interface TunnelProxy {
  attach: (serverPort: number) => void;
  close: () => Promise<void>;
  detach: () => void;
  port: number;
}

const handleIdle = (req: IncomingMessage, res: ServerResponse): void => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }
  res.writeHead(503, { "content-type": "text/plain" });
  res.end("no scenario server attached");
};

const forwardTo = (
  targetPort: number,
  req: IncomingMessage,
  res: ServerResponse,
): void => {
  const upstream = request(
    {
      headers: req.headers,
      hostname: "127.0.0.1",
      method: req.method,
      path: req.url,
      port: targetPort,
      setHost: false,
    },
    (upstreamRes) => {
      res.writeHead(Number(upstreamRes.statusCode), upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstream.on("error", () => {
    res.writeHead(502, { "content-type": "text/plain" });
    res.end("scenario server unreachable");
  });
  req.pipe(upstream);
};

/** Bind a local HTTP forwarder (port 0 picks an ephemeral port). */
export const startTunnelProxy = (
  port = 0,
  host = "127.0.0.1",
): Promise<TunnelProxy> =>
  new Promise((resolve, reject) => {
    // single-assignment-ignore: tracks the active scenario server port
    let targetPort: number | null = null;

    const server: Server = createServer((req, res) => {
      if (targetPort === null) {
        handleIdle(req, res);
        return;
      }
      forwardTo(targetPort, req, res);
    });

    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address() as AddressInfo;
      resolve({
        attach: (serverPort) => {
          targetPort = serverPort;
        },
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
        detach: () => {
          targetPort = null;
        },
        port: address.port,
      });
    });
  });
