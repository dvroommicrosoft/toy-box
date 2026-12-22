import { afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import * as sdk from "@microsoft/copilot-sdk";
import { EventEmitter } from "node:events";
import { SessionConnectionUnavailableError } from "@providers/server/provider";
import type { SessionEvent, SessionMessage } from "@sessions/model";
import { getProcessValue } from "@/shared/server/processState";

/** Fails the way the SDK does once its CLI is gone. */
class FakeClient {
  static instances: FakeClient[] = [];
  cliProcess = Object.assign(new EventEmitter(), { pid: 4242, stderr: new EventEmitter() });
  connected = false;

  constructor() {
    FakeClient.instances.push(this);
  }
  get rpc() {
    if (!this.connected) throw new Error("Client is not connected. Call start() first.");
    return { plugins: { builtin: { set: async () => {} } } };
  }
  async start() {
    this.connected = true;
  }
  async stop() {
    this.connected = false;
    return [];
  }
  async forceStop() {
    this.connected = false;
  }
  async getStatus() {
    return { version: "1.0.0" };
  }
  async listSessions() {
    if (!this.connected) throw new Error("Client not connected");
    return [];
  }
  createSession = async ({ sessionId }: { sessionId: string }) => this.session(sessionId);
  resumeSession = async (sessionId: string) => this.session(sessionId);
  handlers: ((event: { type: string }) => void)[] = [];
  emit(event: { type: string }) {
    for (const handler of this.handlers) handler(event);
  }
  session(sessionId: string) {
    return {
      sessionId,
      on: (handler: (event: { type: string }) => void) => {
        this.handlers.push(handler);
        return () => {};
      },
      send: async () => {
        if (!this.connected) throw new Error("Connection is disposed.");
        return "message";
      },
      disconnect: async () => {},
    };
  }
  crash(signal: NodeJS.Signals) {
    this.connected = false;
    this.cliProcess.stderr.emit("data", Buffer.from("fatal: out of memory\n"));
    this.cliProcess.emit("exit", null, signal);
  }
}

mock.module("@microsoft/copilot-sdk", () => ({ ...sdk, CopilotClient: FakeClient }));
const { copilotProvider } = await import("./provider");
const { replaceOutdatedCopilotClient, startCopilotClient, stopCopilotClient } =
  await import("./client");

const configuration = {
  directory: "/tmp",
  allowUserQuestions: false,
  tools: [],
  instructions: "",
  skillDirectories: [],
};
const message: SessionMessage = { role: "user", clientId: "turn", content: "Hello" };
const tick = () => new Promise((resolve) => setImmediate(resolve));
let sleeps: number[];
let errors: string[];

beforeEach(() => {
  FakeClient.instances = [];
  sleeps = [];
  errors = [];
  spyOn(Bun, "which").mockReturnValue("/bin/sh");
  spyOn(Bun, "sleep").mockImplementation(async (ms) => void sleeps.push(Number(ms)));
  spyOn(console, "error").mockImplementation((...args) => void errors.push(args.join(" ")));
  spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await stopCopilotClient();
  Object.assign(
    getProcessValue("copilot-client-crashes", () => ({})),
    { streak: 0, at: 0 },
  );
  setSystemTime();
  mock.restore();
});

test("a CLI that exits is logged and replaced, and its sessions end their turn and resume on the new one", async () => {
  const connection = await copilotProvider.create("session", configuration);
  const events: SessionEvent[] = [];
  connection.onEvent((event) => events.push(event));
  await connection.send(message);

  FakeClient.instances[0]!.crash("SIGKILL");
  await tick();

  expect(events).toEqual([
    { type: "end", reason: "error", error: "The Copilot CLI exited with signal SIGKILL." },
  ]);
  expect(errors).toEqual([
    expect.stringMatching(
      /^The Copilot CLI \(pid 4242\) exited with signal SIGKILL after \d+s\.\nIts stderr ended with:\nfatal: out of memory$/,
    ),
  ]);
  await expect(connection.send(message)).rejects.toBeInstanceOf(SessionConnectionUnavailableError);

  expect(await copilotProvider.listSessions()).toEqual([]);
  const resumed = await copilotProvider.resume("session", configuration);
  await resumed.send(message);
  await copilotProvider.create("another", configuration);
  expect(FakeClient.instances).toHaveLength(2);
});

test("a connection that closes while its CLI runs is replaced, whether a turn or a catalog finds it", async () => {
  const connection = await copilotProvider.create("session", configuration);
  FakeClient.instances[0]!.connected = false;

  await expect(connection.send(message)).rejects.toBeInstanceOf(SessionConnectionUnavailableError);
  await tick();
  await copilotProvider.listSessions();
  expect(FakeClient.instances).toHaveLength(2);

  FakeClient.instances[1]!.connected = false;
  await copilotProvider.listSessions();
  expect(FakeClient.instances).toHaveLength(3);
});

test("repeated crashes wait longer before each respawn, and a CLI that stayed up starts over", async () => {
  const crashAndRestart = async () => {
    const client = (await startCopilotClient()) as unknown as FakeClient;
    client.crash("SIGSEGV");
    await startCopilotClient();
  };

  await crashAndRestart();
  await crashAndRestart();
  await crashAndRestart();
  await crashAndRestart();
  setSystemTime(Date.now() + 61_000);
  await crashAndRestart();

  const [first, second, third, fourth, afterStable] = sleeps;
  expect(first).toBeWithin(900, 1_001);
  expect(second).toBeWithin(4_900, 5_001);
  expect(third).toBeWithin(29_900, 30_001);
  expect(fourth).toBeWithin(29_900, 30_001);
  expect(afterStable).toBeWithin(900, 1_001);
});

test("an outdated CLI is replaced at once when idle, and idle sessions resume on the installed one", async () => {
  const idle = await copilotProvider.create("session", configuration);

  expect(await replaceOutdatedCopilotClient("2.0.0")).toBe(true);

  expect(FakeClient.instances[0]!.connected).toBe(false);
  await expect(idle.send(message)).rejects.toBeInstanceOf(SessionConnectionUnavailableError);
  await copilotProvider.resume("session", configuration);
  expect(FakeClient.instances).toHaveLength(2);
  expect(sleeps).toEqual([]);
  expect(errors).toEqual([]);
});

test("a CLI on the installed version, or none running, is left alone", async () => {
  expect(await replaceOutdatedCopilotClient("2.0.0")).toBe(false);
  expect(FakeClient.instances).toHaveLength(0);

  await copilotProvider.create("session", configuration);
  expect(await replaceOutdatedCopilotClient("1.0.0")).toBe(false);
  expect(FakeClient.instances[0]!.connected).toBe(true);
  expect(FakeClient.instances).toHaveLength(1);
});

test("an outdated CLI waits for its running turns before it is replaced", async () => {
  const running = await copilotProvider.create("running", configuration);
  const events: SessionEvent[] = [];
  running.onEvent((event) => events.push(event));
  await running.send(message);
  const outdated = FakeClient.instances[0]!;

  const replaced = replaceOutdatedCopilotClient("2.0.0");
  await tick();
  expect(Bun.peek.status(replaced)).toBe("pending");
  expect(outdated.connected).toBe(true);
  expect(FakeClient.instances).toHaveLength(1);

  outdated.emit({ type: "session.idle" });
  expect(await replaced).toBe(true);
  expect(outdated.connected).toBe(false);
  expect(events).toEqual([{ type: "end", reason: "idle" }]);
  await startCopilotClient();
  expect(FakeClient.instances).toHaveLength(2);
});
