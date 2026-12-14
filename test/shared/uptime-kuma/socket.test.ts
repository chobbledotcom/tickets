import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { UptimeKumaError } from "#shared/uptime-kuma/error.ts";
import {
  uptimeKumaConnectionError,
  uptimeKumaWebSocketFactory,
} from "#shared/uptime-kuma/socket.ts";
import { debugMessages, useErrorLogSpy } from "#test-utils/debug-log.ts";
import { connect, FakeWebSocket, socketSetup } from "./socket/support.test.ts";

describe("Uptime Kuma native Socket.IO transport", () => {
  const errorSpy = useErrorLogSpy();
  it("creates a platform WebSocket for the transport URL", () => {
    const raw = new FakeWebSocket();
    const urls: string[] = [];
    const originalWebSocket = globalThis.WebSocket;
    class StubWebSocket {
      constructor(url: string | URL) {
        urls.push(String(url));
        // biome-ignore lint/correctness/noConstructorReturn: stub returns the test FakeWebSocket instance
        return raw;
      }
    }
    Reflect.set(globalThis, "WebSocket", StubWebSocket);

    try {
      expect(
        uptimeKumaWebSocketFactory.create(
          "wss://kuma.example.test/socket.io/?EIO=4&transport=websocket",
        ),
      ).toBe(raw);
      expect(urls).toEqual([
        "wss://kuma.example.test/socket.io/?EIO=4&transport=websocket",
      ]);
    } finally {
      Reflect.set(globalThis, "WebSocket", originalWebSocket);
    }
  });

  it("uses a safe connection error for a non-error value", () => {
    expect(uptimeKumaConnectionError({ password: "hidden" })).toEqual(
      new UptimeKumaError("connection_failed"),
    );
  });

  it("connects through the Engine.IO WebSocket handshake", () => {
    using setup = socketSetup();
    let connected = 0;
    setup.socket.once("connect", () => {
      connected += 1;
    });

    connect(setup);

    expect(setup.urls).toEqual(["wss://kuma.example.test/socket.io/"]);
    expect(setup.raw.sent).toEqual(["40"]);
    expect(connected).toBe(1);
  });

  it("answers Engine.IO pings with their payload", () => {
    using setup = socketSetup();
    connect(setup);

    setup.raw.message("2probe");

    expect(setup.raw.sent).toEqual(["40", "3probe"]);
  });

  it("sends events and resolves their acknowledgements", async () => {
    using setup = socketSetup();
    connect(setup);

    const acknowledgement = setup.socket
      .timeout(500)
      .emitWithAck("login", { username: "owner" });
    setup.raw.message('430[{"ok":true}]');

    await expect(acknowledgement).resolves.toEqual({ ok: true });
    expect(setup.raw.sent).toEqual(["40", '420["login",{"username":"owner"}]']);
  });

  it("returns every acknowledgement value when Kuma sends several", async () => {
    using setup = socketSetup();
    connect(setup);

    const acknowledgement = setup.socket.emitWithAck("values");
    setup.raw.message('430["first","second"]');

    await expect(acknowledgement).resolves.toEqual(["first", "second"]);
  });

  it("increments the acknowledgement number", async () => {
    using setup = socketSetup();
    connect(setup);
    const first = setup.socket.emitWithAck("first");
    setup.raw.message('430["one"]');
    await first;

    const second = setup.socket.emitWithAck("second");
    setup.raw.message('431["two"]');

    await expect(second).resolves.toBe("two");
    expect(setup.raw.sent.slice(-2)).toEqual(['420["first"]', '421["second"]']);
  });

  it("rejects a repeated acknowledgement", async () => {
    using setup = socketSetup();
    connect(setup);
    const acknowledgement = setup.socket.emitWithAck("once");
    setup.raw.message('430["done"]');
    await acknowledgement;

    setup.raw.message('430["again"]');

    expect(setup.raw.closed).toBe(true);
    expect(debugMessages(errorSpy())).toEqual([
      '[Error] E_UPTIME_KUMA detail="socket: invalid_response (unknown_ack id=0)"',
    ]);
  });

  it("delivers a pushed event once", () => {
    using setup = socketSetup();
    connect(setup);
    const values: unknown[] = [];
    setup.socket.once("monitorList", (value) => values.push(value));

    setup.raw.message('42["monitorList",{"7":{"id":7}}]');
    setup.raw.message('42["monitorList",{"8":{"id":8}}]');

    expect(values).toEqual([{ "7": { id: 7 } }]);
  });

  it("removes a waiting event listener", () => {
    using setup = socketSetup();
    connect(setup);
    const values: unknown[] = [];
    const listener = (value: unknown) => values.push(value);
    setup.socket.once("monitorList", listener);

    setup.socket.off("monitorList", listener);
    setup.raw.message('42["monitorList",{}]');

    expect(values).toEqual([]);
  });

  it("keeps other listeners when removing one", () => {
    using setup = socketSetup();
    connect(setup);
    const values: string[] = [];
    const removed = () => values.push("removed");
    setup.socket.once("monitorList", removed);
    setup.socket.once("monitorList", () => values.push("kept"));

    setup.socket.off("monitorList", removed);
    setup.raw.message('42["monitorList",{}]');

    expect(values).toEqual(["kept"]);
  });

  it("times out an unacknowledged event", async () => {
    using time = new FakeTime();
    using setup = socketSetup(100);
    connect(setup);
    const acknowledgement = expect(
      setup.socket.emitWithAck("slow"),
    ).rejects.toMatchObject({ kind: "request_timeout" });

    await time.tickAsync(100);

    await acknowledgement;
  });

  it("uses a custom acknowledgement timeout", async () => {
    using time = new FakeTime();
    using setup = socketSetup(100);
    connect(setup);
    let failed = false;
    setup.socket
      .timeout(20)
      .emitWithAck("fast")
      .catch(() => {
        failed = true;
      });

    await time.tickAsync(20);

    expect(failed).toBe(true);
  });

  it("resets the acknowledgement timeout after one call", async () => {
    using time = new FakeTime();
    using setup = socketSetup(100);
    connect(setup);
    const first = setup.socket.timeout(20).emitWithAck("first");
    setup.raw.message('430["done"]');
    await first;
    let failed = false;
    setup.socket.emitWithAck("second").catch(() => {
      failed = true;
    });

    await time.tickAsync(100);

    expect(failed).toBe(true);
  });

  it("forgets an acknowledgement after it times out", async () => {
    using time = new FakeTime();
    using setup = socketSetup(100);
    connect(setup);
    const acknowledgement = setup.socket
      .emitWithAck("late")
      .catch(() => undefined);
    await time.tickAsync(100);
    await acknowledgement;

    setup.raw.message('430["too late"]');

    expect(setup.raw.closed).toBe(true);
  });

  const frames: readonly (readonly [string, string | Uint8Array, string])[] = [
    ["binary frame", new Uint8Array(), "non_string_frame type=object"],
    ["unknown frame", "9", "unexpected_frame prefix=9 len=1"],
    ["non-numeric frame", "secret", "unexpected_frame prefix=none len=6"],
    ["malformed JSON", "42{", "invalid_json:event:42 len=1"],
    ["numbered malformed event", "4299{", "invalid_json:event:4299 len=3"],
    [
      "bad Engine.IO open",
      "0{}",
      "engine_open pingInterval:object(undefined), pingTimeout:object(undefined), sid:object(undefined)",
    ],
    ["bad Socket.IO error", "44{}", "socket_error message:object(undefined)"],
    ["bad event", "42{}", "event:42 <root>:tuple_with_rest(object)"],
    ["non-string event name", "42[1]", "event:42 0:string(integer)"],
    ["bad acknowledgement", "43bad", "ack_frame <root>:tuple(null)"],
    ["bad acknowledgement data", "430{}", "ack:0 <root>:array(object)"],
    ["unknown acknowledgement", "4399[]", "unknown_ack id=99"],
  ];
  for (const [name, frame, detail] of frames) {
    it(`rejects a ${name}`, async () => {
      using setup = socketSetup();
      connect(setup);
      const acknowledgement = expect(
        setup.socket.emitWithAck("pending"),
      ).rejects.toMatchObject({ detail, kind: "invalid_response" });

      setup.raw.message(frame);

      await acknowledgement;
      expect(setup.raw.closed).toBe(true);
      expect(errorSpy().calls).toHaveLength(0);
    });
  }

  it("rejects a call before connecting", async () => {
    using setup = socketSetup();

    await expect(setup.socket.emitWithAck("early")).rejects.toMatchObject({
      kind: "connection_closed",
    });
  });

  it("rejects a second connection attempt", () => {
    using setup = socketSetup();
    setup.socket.connect();

    expect(() => setup.socket.connect()).toThrow("connection_failed");
    setup.socket.disconnect();
  });

  it("ignores an Engine.IO noop", () => {
    using setup = socketSetup();
    connect(setup);

    setup.raw.message("6");

    expect(setup.raw.closed).toBe(false);
  });
});
