import { expect, test } from "bun:test";
import { z } from "zod";
import { serveTools, stopToolServer } from "./toolServer";

test("the MCP server serves a session's tools to its token alone and reports terminal ones", async () => {
  const terminated: string[] = [];
  const {
    url,
    authorization: own,
    dispose,
  } = serveTools({
    tools: [
      {
        name: "finish",
        description: "Finish.",
        parameters: z.object({ text: z.string() }),
        isTerminal: true,
        handler: async (args) => (args as { text: string }).text,
      },
    ],
    onTerminal: (name) => terminated.push(name),
    toolMeta: { "test/alwaysLoad": true },
  });
  const call = (method: string, params: object, authorization = own) =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });

  expect((await call("tools/list", {}, "Bearer other")).status).toBe(401);
  expect(await (await call("tools/list", {})).json()).toMatchObject({
    result: { tools: [{ name: "finish", _meta: { "test/alwaysLoad": true } }] },
  });
  expect(
    await (await call("tools/call", { name: "finish", arguments: { text: "done" } })).json(),
  ).toMatchObject({ result: { content: [{ type: "text", text: "done" }] } });
  expect(terminated).toEqual(["finish"]);

  dispose();
  expect((await call("tools/list", {})).status).toBe(401);
  await stopToolServer();
});

test("answers under a dev server that replaces the global Response", async () => {
  const Native = globalThis.Response;
  // As srvx's does: it inherits Response without being one that Bun.serve accepts.
  class Replaced {
    #native: Response;
    constructor(body?: ConstructorParameters<typeof Native>[0], init?: ResponseInit) {
      this.#native = new Native(body, init);
    }
    get status() {
      return this.#native.status;
    }
    get headers() {
      return this.#native.headers;
    }
    get body() {
      return this.#native.body;
    }
  }
  Object.setPrototypeOf(Replaced, Native);
  Object.setPrototypeOf(Replaced.prototype, Native.prototype);
  globalThis.Response = Replaced as unknown as typeof Response;
  try {
    const { url, authorization } = serveTools({ tools: [], onTerminal() {} });
    const list = await fetch(url, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(await list.json()).toMatchObject({ result: { tools: [] } });
    expect((await fetch(url, { method: "POST" })).status).toBe(401);
  } finally {
    globalThis.Response = Native;
    await stopToolServer();
  }
});
