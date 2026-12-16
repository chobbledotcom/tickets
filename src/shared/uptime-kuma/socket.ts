import * as v from "valibot";
import { makeCounter } from "#shared/counter.ts";
import { recordCell } from "#shared/fp-cells.ts";
import { parseJsonWith } from "#shared/read-json.ts";
import { NonNegativeIntSchema } from "#shared/validation/number.ts";
import { UptimeKumaError } from "./error.ts";
import { reportKumaFailure } from "./report.ts";
import { parseKumaResponse } from "./schemas.ts";

export const SOCKET_TIMEOUT_MS = 10_000;

export type SocketListener = (...args: unknown[]) => void;

export interface UptimeKumaSocket {
  connect(): unknown;
  disconnect(): unknown;
  emitWithAck(event: string, ...args: unknown[]): Promise<unknown>;
  off(event: string, listener: SocketListener): unknown;
  once(event: string, listener: SocketListener): unknown;
  timeout(milliseconds: number): UptimeKumaSocket;
}

/** @unread-fields provider-input: KumaSocket.connect assigns onclose, onerror,
 * and onmessage on the runtime WebSocket, which invokes them on socket events. */
export interface UptimeKumaWebSocket {
  close(): void;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  send(data: string): void;
}

export const uptimeKumaWebSocketFactory = {
  create: (url: string): UptimeKumaWebSocket => new WebSocket(url),
};

const EngineOpenSchema = v.object({
  pingInterval: v.number(),
  pingTimeout: v.number(),
  sid: v.string(),
});

const EventFrameSchema = v.tupleWithRest([v.string()], v.unknown());
const AckDataSchema = v.array(v.unknown());
const SocketErrorSchema = v.object({ message: v.string() });
const AckFrameMatchSchema = v.tuple([
  v.string(),
  NonNegativeIntSchema,
  v.string(),
]);

type PendingAck = {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
  timer: number;
};

export const uptimeKumaConnectionError = (value: unknown): Error =>
  value instanceof Error ? value : new UptimeKumaError("connection_failed");

const invalidResponse = (detail: string): UptimeKumaError =>
  new UptimeKumaError("invalid_response", detail);

const numericPrefix = (frame: string): string =>
  /^\d{1,4}/.exec(frame)?.[0] ?? "none";

const parseJson = (value: string, context: string): unknown =>
  parseJsonWith(() => {
    throw invalidResponse(`invalid_json:${context} len=${value.length}`);
  })(value);

const parseJsonAs = <TSchema extends v.GenericSchema>(
  label: string,
  schema: TSchema,
  value: string,
): v.InferOutput<TSchema> =>
  parseKumaResponse(label, schema, parseJson(value, label));

const parseAck = (frame: string): { id: number; value: unknown } => {
  const [, id, data] = parseKumaResponse(
    "ack_frame",
    AckFrameMatchSchema,
    /^43(\d+)(.*)$/.exec(frame),
  );
  const values = parseJsonAs(`ack:${id}`, AckDataSchema, data);
  return {
    id,
    value: values.length === 1 ? values[0] : values,
  };
};

export const createUptimeKumaSocket = (
  url: string,
  timeoutMs: number,
): UptimeKumaSocket => {
  const ackIds = makeCounter();
  const acks = new Map<number, PendingAck>();
  const listeners = new Map<string, Set<SocketListener>>();
  const state = recordCell<{
    ackTimeoutMs: number;
    closedByClient: boolean;
    connected: boolean;
    connectTimer: number | null;
    everConnected: boolean;
    raw: UptimeKumaWebSocket | null;
  }>({
    ackTimeoutMs: timeoutMs,
    closedByClient: false,
    connected: false,
    connectTimer: null,
    everConnected: false,
    raw: null,
  });

  const clearConnectTimer = (): void => {
    const timer = state.get().connectTimer;
    if (timer === null) return;
    clearTimeout(timer);
    state.patch({ connectTimer: null });
  };

  const changeListeners = (
    event: string,
    change: (eventListeners: Set<SocketListener>) => void,
  ): void => {
    const eventListeners = listeners.get(event);
    if (eventListeners === undefined) return;
    change(eventListeners);
    // single-assignment-ignore: removes empty listener bucket from registry
    if (eventListeners.size === 0) listeners.delete(event);
  };

  const emit = (event: string, ...args: unknown[]): void => {
    changeListeners(event, (eventListeners) => {
      const waiting = [...eventListeners];
      // single-assignment-ignore: clears one-shot listeners before dispatch
      eventListeners.clear();
      for (const listener of waiting) listener(...args);
    });
  };

  const rejectAcks = (error: Error): void => {
    for (const [id, pending] of acks) {
      clearTimeout(pending.timer);
      // single-assignment-ignore: removes rejected ack from pending map
      acks.delete(id);
      pending.reject(error);
    }
  };

  const fail = (error: Error): void => {
    const current = state.get();
    if (current.everConnected && acks.size === 0) {
      reportKumaFailure("socket", error);
    }
    clearConnectTimer();
    rejectAcks(error);
    if (!current.everConnected) emit("connect_error", error);
    state.patch({ connected: false });
    state.get().raw?.close();
  };

  const attempt = (action: () => void): void => {
    try {
      action();
    } catch (error) {
      fail(uptimeKumaConnectionError(error));
    }
  };

  const closed = (): void => {
    clearConnectTimer();
    const error = new UptimeKumaError("connection_closed");
    rejectAcks(error);
    const current = state.get();
    if (!current.closedByClient && !current.everConnected) {
      emit("connect_error", error);
    }
    state.patch({ connected: false });
  };

  const resolveAck = (frame: string): void => {
    const ack = parseAck(frame);
    const pending = acks.get(ack.id);
    if (pending === undefined) {
      throw invalidResponse(`unknown_ack id=${ack.id}`);
    }
    clearTimeout(pending.timer);
    // single-assignment-ignore: removes settled ack from pending map
    acks.delete(ack.id);
    pending.resolve(ack.value);
  };

  const readSocketIoFrame = (frame: string): boolean => {
    if (frame.startsWith("40")) {
      state.patch({ connected: true, everConnected: true });
      clearConnectTimer();
      emit("connect");
      return true;
    }
    if (frame.startsWith("42")) {
      const [event, ...args] = parseJsonAs(
        `event:${numericPrefix(frame)}`,
        EventFrameSchema,
        frame.slice(2),
      );
      emit(event, ...args);
      return true;
    }
    if (frame.startsWith("43")) {
      resolveAck(frame);
      return true;
    }
    if (frame.startsWith("44")) {
      throw new Error(
        parseJsonAs("socket_error", SocketErrorSchema, frame.slice(2)).message,
      );
    }
    return false;
  };

  const readFrame = (frame: string): void => {
    if (frame.startsWith("0")) {
      parseJsonAs("engine_open", EngineOpenSchema, frame.slice(1));
      state.get().raw?.send("40");
      return;
    }
    if (frame.startsWith("2")) {
      state.get().raw?.send(`3${frame.slice(1)}`);
      return;
    }
    if (readSocketIoFrame(frame)) return;
    if (frame === "1" || frame === "41") {
      fail(new UptimeKumaError("connection_closed"));
      return;
    }
    if (frame === "6") return;
    throw invalidResponse(
      `unexpected_frame prefix=${numericPrefix(frame)} len=${frame.length}`,
    );
  };

  const message = (data: unknown): void => {
    attempt(() => {
      if (typeof data !== "string") {
        throw invalidResponse(`non_string_frame type=${typeof data}`);
      }
      readFrame(data);
    });
  };

  const socket: UptimeKumaSocket = {
    connect: (): void => {
      if (state.get().raw !== null) {
        throw new UptimeKumaError("connection_failed");
      }
      attempt(() => {
        const raw = uptimeKumaWebSocketFactory.create(url);
        state.patch({ raw });
        // single-assignment-ignore: attaches WebSocket close event handler
        raw.onclose = () => closed();
        // single-assignment-ignore: attaches WebSocket error event handler
        raw.onerror = () => fail(new UptimeKumaError("connection_failed"));
        // single-assignment-ignore: attaches WebSocket message event handler
        raw.onmessage = (event) => message(event.data);
        state.patch({
          connectTimer: setTimeout(
            () => fail(new UptimeKumaError("connection_timeout")),
            timeoutMs,
          ),
        });
      });
    },
    disconnect: (): void => {
      state.patch({ closedByClient: true });
      clearConnectTimer();
      const current = state.get();
      if (current.connected) current.raw?.send("41");
      current.raw?.close();
      rejectAcks(new UptimeKumaError("connection_closed"));
    },
    emitWithAck: (event: string, ...args: unknown[]): Promise<unknown> => {
      const current = state.get();
      if (!current.connected || current.raw === null) {
        return Promise.reject(new UptimeKumaError("connection_closed"));
      }
      const id = ackIds.next();
      const ackTimeout = current.ackTimeoutMs;
      state.patch({ ackTimeoutMs: timeoutMs });
      const promise = new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          // single-assignment-ignore: removes timed-out ack from pending map
          acks.delete(id);
          reject(new UptimeKumaError("request_timeout"));
        }, ackTimeout);
        // single-assignment-ignore: tracks pending ack in live socket map
        acks.set(id, { reject, resolve, timer });
      });
      current.raw.send(`42${id}${JSON.stringify([event, ...args])}`);
      return promise;
    },
    off: (event: string, listener: SocketListener): void => {
      changeListeners(event, (eventListeners) => {
        // single-assignment-ignore: removes listener from live event set
        eventListeners.delete(listener);
      });
    },
    once: (event: string, listener: SocketListener): void => {
      const current = listeners.get(event);
      const eventListeners =
        current === undefined ? new Set<SocketListener>() : current;
      // single-assignment-ignore: registers listener in live event set
      eventListeners.add(listener);
      // single-assignment-ignore: stores event listener set in registry
      listeners.set(event, eventListeners);
    },
    timeout: (milliseconds: number): UptimeKumaSocket => {
      state.patch({ ackTimeoutMs: milliseconds });
      return socket;
    },
  };

  return socket;
};
