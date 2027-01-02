// ACP takes tools only as MCP servers, so one loopback HTTP server serves every session's Toy Box
// tools, and each session's bearer token selects its own.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { getProcessValue, sharedMap } from "@/shared/server/processState";
import { toolInputSchema, type SessionConfiguration } from "../provider";
import type { McpServer as McpServerAddress } from "./protocol";

type Registration = {
  tools: SessionConfiguration["tools"];
  onTerminal: (name: string) => void;
};

const registrations = sharedMap<Registration>("agy-tools");
const listener = getProcessValue("agy-tool-server", () => ({
  server: undefined as ReturnType<typeof Bun.serve> | undefined,
}));

export function serveAgyTools(registration: Registration) {
  const token = crypto.randomUUID();
  registrations.set(token, registration);
  // Tools can wait on other sessions, so requests never idle out.
  listener.server ??= Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => nativeResponse(await handleAgyToolRequest(request)),
  });
  const address: McpServerAddress = {
    type: "http",
    name: "toybox",
    url: `http://127.0.0.1:${listener.server.port}/mcp`,
    headers: [{ name: "Authorization", value: `Bearer ${token}` }],
  };
  return { address, dispose: () => void registrations.delete(token) };
}

export async function stopAgyTools(): Promise<void> {
  registrations.clear();
  const { server } = listener;
  listener.server = undefined;
  await server?.stop(true);
}

// Nitro replaces the global Response with srvx's NodeResponse, which Bun.serve rejects, so each
// reply is rebuilt with the native class it extends.
function nativeResponse(response: Response): Response {
  let Native: typeof Response = globalThis.Response;
  while (Object.getPrototypeOf(Native)?.prototype) Native = Object.getPrototypeOf(Native);
  if (response.constructor === Native) return response;
  const { body, status, statusText, headers } = response;
  return new Native(body, { status, statusText, headers });
}

async function handleAgyToolRequest(request: Request): Promise<Response> {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  const registration = token ? registrations.get(token) : undefined;
  if (!registration) return new Response(null, { status: 401 });
  // Stateless: every message is its own request, and no server-initiated stream is offered.
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await createToolServer(registration).connect(transport);
  return transport.handleRequest(request);
}

function createToolServer({ tools, onTerminal }: Registration): McpServer {
  const instance = new McpServer({ name: "toybox", version: "1" }, { capabilities: { tools: {} } });
  instance.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: toolInputSchema(tool.parameters),
      // A deferred tool costs the model a file read to learn its schema, so every one is loaded.
      _meta: { "antigravity/alwaysLoad": true },
    })),
  }));
  instance.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const tool = tools.find(({ name }) => name === params.name);
      if (!tool) throw new Error(`Tool ${params.name} is unavailable in this session.`);
      const text = await tool.handler(params.arguments ?? {});
      if (tool.isTerminal) onTerminal(tool.name);
      return { content: [{ type: "text", text }] };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { content: [{ type: "text", text }], isError: true };
    }
  });
  return instance;
}
