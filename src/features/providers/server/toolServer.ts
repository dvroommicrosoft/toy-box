// Toy Box's tools for CLIs that take them only as MCP servers. One loopback HTTP server serves every
// such session, and each session's bearer token selects its own tools.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { getProcessValue, sharedMap } from "@/shared/server/processState";
import { toolInputSchema, type SessionConfiguration } from "./provider";

type Registration = {
  tools: SessionConfiguration["tools"];
  onTerminal: (name: string) => void;
  /** Metadata its CLI reads on every listed tool. */
  toolMeta?: Record<string, unknown>;
};

const registrations = sharedMap<Registration>("mcp-tools");
const listener = getProcessValue("mcp-tool-server", () => ({
  server: undefined as ReturnType<typeof Bun.serve> | undefined,
}));

export function serveTools(registration: Registration) {
  const token = crypto.randomUUID();
  registrations.set(token, registration);
  // Tools can wait on other sessions, so requests never idle out.
  listener.server ??= Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: handleToolRequest,
  });
  return {
    url: `http://127.0.0.1:${listener.server.port}/mcp`,
    authorization: `Bearer ${token}`,
    dispose: () => void registrations.delete(token),
  };
}

export async function stopToolServer(): Promise<void> {
  registrations.clear();
  const { server } = listener;
  listener.server = undefined;
  await server?.stop(true);
}

/** Bun.serve takes only its own Response, and Vite's dev server replaces the global one with a
 *  look-alike that inherits from it. */
async function handleToolRequest(request: Request): Promise<Response> {
  const response = await answerToolRequest(request);
  let NativeResponse = Response;
  while (Object.getPrototypeOf(NativeResponse).prototype)
    NativeResponse = Object.getPrototypeOf(NativeResponse);
  const { body, status, headers } = response;
  return new NativeResponse(body, { status, headers });
}

async function answerToolRequest(request: Request): Promise<Response> {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  const registration = token ? registrations.get(token) : undefined;
  if (!registration) return new Response(null, { status: 401 });
  // Stateless: every message is its own request, and no server-initiated stream is offered.
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await createToolServer(registration).connect(transport);
  return transport.handleRequest(request);
}

function createToolServer({ tools, onTerminal, toolMeta }: Registration): McpServer {
  const instance = new McpServer({ name: "toybox", version: "1" }, { capabilities: { tools: {} } });
  instance.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: toolInputSchema(tool.parameters),
      _meta: toolMeta,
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
