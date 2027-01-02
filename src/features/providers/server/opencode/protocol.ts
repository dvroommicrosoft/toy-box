// The parts of OpenCode 1.x's HTTP API that this provider uses.

export type ModelReference = { providerID: string; modelID: string; variant?: string };

export type NativeError = { name: string; data?: { message?: string } };

export type OpenCodeSession = {
  id: string;
  title: string;
  directory: string;
  model?: { providerID: string; id: string; variant?: string };
  time: { created: number; updated: number };
};

type MessageBase = { id: string; sessionID: string };

export type OpenCodeMessage = MessageBase &
  (
    | { role: "user"; time: { created: number }; model?: ModelReference }
    | {
        role: "assistant";
        time: { created: number; completed?: number };
        providerID: string;
        modelID: string;
        /** Set on the message a compaction writes. */
        summary?: boolean;
        finish?: string;
        error?: NativeError;
        tokens?: {
          input: number;
          output: number;
          reasoning: number;
          cache: { read: number; write: number };
        };
      }
  );

export type ToolState = {
  status: "pending" | "running" | "completed" | "error";
  input?: Record<string, unknown>;
  output?: string;
  error?: string;
  metadata?: Record<string, unknown>;
  attachments?: { mime: string; url: string }[];
};

type PartBase = { id: string; sessionID: string; messageID: string };

export type ToolPart = PartBase & {
  type: "tool";
  tool: string;
  callID: string;
  state: ToolState;
};

export type OpenCodePart =
  | (PartBase & {
      type: "text";
      text: string;
      /** Written by the CLI rather than the user. */
      synthetic?: boolean;
      time?: { start: number; end?: number };
    })
  | (PartBase & { type: "reasoning"; text: string; time: { start: number; end?: number } })
  | (PartBase & { type: "file"; mime: string; url: string })
  | ToolPart
  | (PartBase & { type: "compaction" | "step-start" | "step-finish" | "patch" | "retry" });

export type StoredMessage = { info: OpenCodeMessage; parts: OpenCodePart[] };

export type NativeQuestion = {
  question: string;
  options?: { label: string }[];
  /** Whether a typed answer is accepted, which is the default. */
  custom?: boolean;
};

export type QuestionRequest = {
  id: string;
  sessionID: string;
  questions: NativeQuestion[];
  tool?: { messageID: string; callID: string };
};

export type OpenCodeEvent =
  | { type: "server.connected"; properties: object }
  | { type: "message.updated"; properties: { info: OpenCodeMessage } }
  | { type: "message.part.updated"; properties: { part: OpenCodePart } }
  | {
      type: "message.part.delta";
      properties: {
        sessionID: string;
        messageID: string;
        partID: string;
        field: string;
        delta: string;
      };
    }
  | { type: "session.updated"; properties: { info: Pick<OpenCodeSession, "id" | "title"> } }
  | {
      type: "session.status";
      properties: { sessionID: string; status: { type: "idle" | "busy" | "retry" } };
    }
  | { type: "session.idle"; properties: { sessionID: string } }
  | { type: "session.error"; properties: { sessionID?: string; error?: NativeError } }
  | { type: "question.asked"; properties: QuestionRequest }
  | { type: "permission.asked"; properties: { id: string; sessionID: string } };

export type NativeProvider = {
  id: string;
  name: string;
  /** Present when the owner added a credential. */
  key?: string;
  models: Record<string, NativeModel>;
};

export type NativeModel = {
  name: string;
  status?: string;
  limit?: { context: number };
  capabilities?: { toolcall?: boolean; output?: { text?: boolean } };
  variants?: Record<string, unknown>;
};
