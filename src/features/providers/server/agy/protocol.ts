// The parts of the Agent Client Protocol that `agy acp` speaks and this provider reads.

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };

export type ToolCallContent =
  | { type: "content"; content: ContentBlock }
  | { type: "diff"; path: string; newText: string; oldText?: string };

export type AcpToolCall = {
  toolCallId: string;
  name: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  rawInput?: Record<string, unknown>;
  rawOutput?: unknown;
  content?: ToolCallContent[];
};

export type SessionUpdate =
  | { sessionUpdate: "user_message_chunk"; content: ContentBlock }
  | { sessionUpdate: "agent_message_chunk"; content: ContentBlock; messageId?: string }
  | ({ sessionUpdate: "tool_call" | "tool_call_update" } & AcpToolCall)
  | { sessionUpdate: "usage_update"; used: number; size: number }
  | { sessionUpdate: "session_info_update"; title?: string };

export type SessionNotification = { sessionId: string; update: SessionUpdate };

export type ElicitationRequest = {
  sessionId: string;
  toolCallId: string;
  requestedSchema: { properties: Record<string, ElicitationProperty> };
};

export type ElicitationProperty = {
  type: string;
  title?: string;
  oneOf?: { const: string; title: string }[];
  items?: {
    anyOf?: { const: string; title: string }[];
    oneOf?: { const: string; title: string }[];
  };
};

export type PermissionRequest = {
  sessionId: string;
  options: { optionId: string; kind: string }[];
};

export type AcpRequest = { id: string | number } & (
  | { method: "elicitation/create"; params: ElicitationRequest }
  | { method: "session/request_permission"; params: PermissionRequest }
);

export type McpServer = {
  type: "http";
  name: string;
  url: string;
  headers: { name: string; value: string }[];
};

type SessionSetup = {
  cwd: string;
  mcpServers: McpServer[];
  _meta?: { antigravity: { systemPrompt: { append: string } } };
};

type SessionInfo = { sessionId: string; cwd: string; title?: string; updatedAt?: string };

export type AcpMethods = {
  initialize: {
    params: { protocolVersion: number; clientCapabilities: object };
    result: { agentInfo?: { version?: string } };
  };
  "session/new": {
    params: SessionSetup;
    result: { sessionId: string; models?: { currentModelId?: string } };
  };
  "session/resume": {
    params: SessionSetup & { sessionId: string };
    result: { models?: { currentModelId?: string } };
  };
  "session/load": { params: SessionSetup & { sessionId: string }; result: unknown };
  "session/list": {
    params: { cursor?: string };
    result: { sessions: SessionInfo[]; nextCursor?: string };
  };
  "session/set_model": { params: { sessionId: string; modelId: string }; result: unknown };
  "session/prompt": {
    params: { sessionId: string; prompt: ContentBlock[] };
    result: { stopReason: string };
  };
};
