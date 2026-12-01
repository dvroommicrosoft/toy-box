import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  channelPushServerAgentConfiguration,
  closeAllChannelPushServers,
  closeChannelPushServers,
  PUSH_SERVER_CONFIG_PATH,
  pushEventMeta,
  pushServerToolName,
  readPushServerDefinitions,
  type PushServerEvent,
} from "./pushServers";
import { getProblems, resolveProblems } from "@workspace/server/state/problems";

afterEach(async () => {
  await closeAllChannelPushServers();
  resolveProblems("channel-push");
});

async function channelDirectory(config: unknown) {
  const directory = await mkdtemp(join(tmpdir(), "toybox-push-servers-"));
  await mkdir(join(directory, ".toy-box"), { recursive: true });
  await writeFile(join(directory, PUSH_SERVER_CONFIG_PATH), JSON.stringify(config));
  return directory;
}

test("a directory names push servers with the push adapter's fields, relative to the directory", async () => {
  const directory = await channelDirectory({
    servers: {
      guild: { command: "ait", args: ["mcp", "--label", "lead", "./server.js"], env: { A: "1" } },
      off: { command: "nope", enabled: false },
    },
  });
  expect(readPushServerDefinitions(directory)).toEqual([
    {
      name: "guild",
      command: "ait",
      args: ["mcp", "--label", "lead", join(directory, "server.js")],
      env: { A: "1" },
      cwd: directory,
    },
  ]);
  expect(readPushServerDefinitions(await mkdtemp(join(tmpdir(), "toybox-none-")))).toEqual([]);
});

test("event meta keeps only identifier keys with values, and tool names are prefixed", () => {
  expect(
    pushEventMeta({ event: "notice", "bad-key": "x", source: "spoof", n: 3, gone: null }),
  ).toEqual({ event: "notice", n: "3" });
  expect(pushServerToolName("guild", "task.next")).toBe("guild_task_next");
});

const FAKE_SERVER = `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
const server = new McpServer(
  { name: "fake", version: "1" },
  { capabilities: { experimental: { "claude/channel": {} } }, instructions: "Reply with fake_reply." },
);
server.registerTool("reply", { description: "Reply", inputSchema: { text: z.string() } }, async ({ text }) => {
  setTimeout(() => server.server.notification({
    method: "notifications/claude/channel",
    params: { content: "echo " + text, meta: { event: "message", replyTo: "m-1" } },
  }), 10);
  return { content: [{ type: "text", text: "sent " + text }] };
});
await server.connect(new StdioServerTransport());
`;

test("the lead receives a server's tools and instructions, and its pushes as events", async () => {
  const directory = await channelDirectory({
    servers: {
      fake: { command: process.execPath, args: [join(import.meta.dir, ".fake-push-server.ts")] },
    },
  });
  await writeFile(join(import.meta.dir, ".fake-push-server.ts"), FAKE_SERVER);
  try {
    const events: [string, PushServerEvent][] = [];
    const received = Promise.withResolvers<void>();
    const { tools, instructions } = await channelPushServerAgentConfiguration(
      { id: "channel-1", directory },
      (channelId, event) => {
        events.push([channelId, event]);
        received.resolve();
      },
    );
    expect(tools.map(({ name }) => name)).toEqual(["fake_reply"]);
    expect(instructions).toContain("Reply with fake_reply.");
    const reply = tools[0]!;
    expect(reply.parameters!.safeParse({}).success).toBe(false);
    expect(await reply.handler({ text: "hi" }, { sessionId: "channel-1", directory })).toBe(
      "sent hi",
    );
    await received.promise;
    expect(events).toEqual([
      [
        "channel-1",
        { source: "fake", content: "echo hi", meta: { event: "message", replyTo: "m-1" } },
      ],
    ]);
  } finally {
    await Bun.file(join(import.meta.dir, ".fake-push-server.ts")).delete();
  }
});

test("a server that stops while starting is reported with what it wrote to stderr", async () => {
  const directory = await channelDirectory({
    servers: {
      broken: {
        command: process.execPath,
        args: ["-e", "console.error('token refused'); process.exit(40)"],
      },
    },
  });
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { tools } = await channelPushServerAgentConfiguration(
      { id: "channel-2", directory },
      () => {},
    );
    expect(tools).toEqual([]);
    expect(String(logged.mock.calls[0]?.[1])).toContain("token refused");
  } finally {
    logged.mockRestore();
  }
});

test("a server that failed to start is retried by the next call", async () => {
  const directory = await channelDirectory({
    servers: { broken: { command: process.execPath, args: ["-e", "process.exit(40)"] } },
  });
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const channel = { id: "channel-3", directory };
    await channelPushServerAgentConfiguration(channel, () => {});
    await channelPushServerAgentConfiguration(channel, () => {});
    expect(logged).toHaveBeenCalledTimes(2);
  } finally {
    logged.mockRestore();
  }
});

test("a failed start becomes a workspace problem that closing the channel's servers clears", async () => {
  const directory = await channelDirectory({
    servers: {
      broken: {
        command: process.execPath,
        args: ["-e", "console.error('token refused'); process.exit(40)"],
      },
    },
  });
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    await channelPushServerAgentConfiguration({ id: "channel-4", directory }, () => {});
    const problems = getProblems().filter(({ id }) => id.startsWith("channel-push:channel-4:"));
    expect(problems.map(({ id }) => id)).toEqual(["channel-push:channel-4:broken"]);
    expect(problems[0]!.message).toContain("token refused");
    await closeChannelPushServers("channel-4");
    expect(getProblems().filter(({ id }) => id.startsWith("channel-push:channel-4"))).toEqual([]);
  } finally {
    logged.mockRestore();
  }
});

test("an unreadable config becomes a workspace problem", async () => {
  const directory = await mkdtemp(join(tmpdir(), "toybox-push-servers-"));
  await mkdir(join(directory, ".toy-box"), { recursive: true });
  await writeFile(join(directory, PUSH_SERVER_CONFIG_PATH), "{not json");
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    await channelPushServerAgentConfiguration({ id: "channel-5", directory }, () => {});
    expect(getProblems().map(({ id }) => id)).toContain("channel-push:channel-5:config");
  } finally {
    logged.mockRestore();
  }
});
