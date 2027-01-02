// One projector for live events and stored messages, which share messages, parts, and IDs. A part's
// ID identifies its text or tool call, since models can repeat call IDs.
import type { SessionEvent, SessionMessage, SessionQuestionBase, ToolCall } from "@sessions/model";
import { providerRefusal } from "@providers/server/refusal";
import { decodeInput, inputImages, readImages } from "./messages";
import { toModelConfiguration } from "./models";
import type {
  NativeError,
  NativeQuestion,
  OpenCodeMessage,
  OpenCodePart,
  QuestionRequest,
  StoredMessage,
  ToolPart,
} from "./protocol";

/** The CLI prefixes an MCP server's tools with its name. */
export const TOY_BOX_PREFIX = "toybox_";

type LiveOptions = {
  /** The submission a live user message echoes. */
  takeInput?: () => SessionMessage | undefined;
  /** Each model's context window, by its Toy Box name. */
  windows?: ReadonlyMap<string, number>;
};

export function createProjector(
  sessionId: string,
  { takeInput, windows = new Map() }: LiveOptions = {},
) {
  const messages = new Map<string, OpenCodeMessage>();
  type Text = {
    type: "text" | "reasoning";
    content: string;
    /** How much of the content has been sent as complete. */
    committed: number;
    done: boolean;
    parentToolCallId?: string;
  };
  const texts = new Map<string, Text>();
  const calls = new Map<string, { started: boolean; ended: boolean; output: string }>();
  /** Part IDs by the message and call ID that a question request names. */
  const callParts = new Map<string, string>();
  /** The root's agent call that each subagent session works for. */
  const agents = new Map<string, string>();
  const models = new Map<string, string>();

  /** The fields that nest an event under its agent call, or undefined for another session's. */
  function scope(session: string): { parentToolCallId?: string } | undefined {
    if (session === sessionId) return {};
    const parentToolCallId = agents.get(session);
    return parentToolCallId ? { parentToolCallId } : undefined;
  }

  function projectModel(info: OpenCodeMessage, parent: { parentToolCallId?: string }) {
    const reference = info.role === "user" ? info.model : undefined;
    if (!reference) return [];
    const model = toModelConfiguration(reference);
    const key = JSON.stringify(model);
    if (models.get(info.sessionID) === key) return [];
    models.set(info.sessionID, key);
    return [{ type: "model_changed" as const, model, ...parent }];
  }

  function message(info: OpenCodeMessage): SessionEvent[] {
    const parent = scope(info.sessionID);
    if (!parent) return [];
    const previous = messages.get(info.id);
    messages.set(info.id, info);
    if (info.role === "user") return parent.parentToolCallId ? projectModel(info, parent) : [];
    if (parent.parentToolCallId) return [];
    if (info.summary) {
      if (!previous) return [{ type: "status", status: "compacting" }];
      const finished = previous.role === "assistant" && !previous.time.completed;
      return finished && info.time.completed ? [{ type: "status", status: "thinking" }] : [];
    }
    const window = windows.get(`${info.providerID}/${info.modelID}`);
    const { input = 0, output = 0, reasoning = 0, cache } = info.tokens ?? {};
    const tokens = input + output + reasoning + (cache?.read ?? 0) + (cache?.write ?? 0);
    return window && tokens
      ? [{ type: "context_usage_changed", usage: { tokens, tokenWindow: window } }]
      : [];
  }

  /** A root user message, unless the CLI wrote it to start or continue from a compaction. */
  function input(info: OpenCodeMessage, parts: readonly OpenCodePart[]): SessionEvent[] {
    const text = parts.filter((part) => part.type === "text" && !part.synthetic);
    if (!text.length) return [];
    const submission = takeInput?.();
    return [
      decodeInput(
        text.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
        {
          timestamp: new Date(info.time.created).toISOString(),
          ...(submission ? { clientId: submission.clientId } : {}),
        },
        // The live echo sends each part on its own, text first.
        submission?.role === "user" ? submission.attachments : inputImages(parts),
      ),
      ...projectModel(info, {}),
    ];
  }

  function part(value: OpenCodePart): SessionEvent[] {
    const parent = scope(value.sessionID);
    const info = messages.get(value.messageID);
    if (!parent || !info) return [];
    if (info.role === "user") {
      if (parent.parentToolCallId || value.type !== "text" || texts.has(value.id)) return [];
      texts.set(value.id, { type: "text", content: value.text, committed: 0, done: true });
      return input(info, [value]);
    }
    if (info.summary) return [];
    if (value.type === "tool") return tool(value, parent);
    if (value.type !== "text" && value.type !== "reasoning") return [];
    const text = texts.get(value.id) ?? {
      type: value.type,
      content: "",
      committed: 0,
      done: false,
      ...parent,
    };
    texts.set(value.id, text);
    if (text.done) return [];
    text.content = value.text;
    if (!value.time?.end) return [];
    text.done = true;
    return complete(value.id, text);
  }

  /** Send what of a text is not yet complete. */
  function complete(id: string, text: Text): SessionEvent[] {
    const { type, parentToolCallId } = text;
    const content = text.content.slice(text.committed);
    text.committed = text.content.length;
    if (!content) return [];
    const parent = parentToolCallId ? { parentToolCallId } : {};
    return type === "text"
      ? [{ type: "assistant_message", content, messageId: id, ...parent }]
      : [{ type: "reasoning", content, ...parent }];
  }

  /** The CLI closes a step's text only after its calls start, but a message's preview must be
   *  complete before a call joins it, or the reducer would repeat the text after the call. */
  function completeBeforeCall(): SessionEvent[] {
    return [...texts].flatMap(([id, text]) =>
      text.done || text.type !== "text" || text.parentToolCallId ? [] : complete(id, text),
    );
  }

  function delta(session: string, partId: string, content: string): SessionEvent[] {
    const parent = scope(session);
    // A compaction's parts are never registered, so its deltas stop here.
    const text = texts.get(partId);
    if (!parent || !text || text.done) return [];
    const first = !text.content;
    text.content += content;
    if (text.type === "reasoning")
      return [{ type: first ? "reasoning" : "reasoning_delta", content, ...parent }];
    return parent.parentToolCallId ? [] : [{ type: "delta", content, messageId: partId }];
  }

  function tool(value: ToolPart, parent: { parentToolCallId?: string }): SessionEvent[] {
    const { id, state } = value;
    callParts.set(`${value.messageID}:${value.callID}`, id);
    const childId = state.metadata?.sessionId;
    if (value.tool === "task" && typeof childId === "string")
      agents.set(childId, parent.parentToolCallId ?? id);
    if (state.status === "pending") return [];
    const ended = state.status === "completed" || state.status === "error";
    if (value.tool === "todowrite") return ended && !parent.parentToolCallId ? todos(value) : [];

    const call = calls.get(id) ?? { started: false, ended: false, output: "" };
    calls.set(id, call);
    const events: SessionEvent[] = [];
    const questions =
      value.tool === "question" && !parent.parentToolCallId
        ? readQuestions(state.input)
        : undefined;
    if (!call.started) {
      call.started = true;
      if (!parent.parentToolCallId) events.push(...completeBeforeCall());
      if (questions) events.push(...startQuestions(id, questions));
      else {
        const { name, arguments: args } = canonicalTool(value);
        events.push({
          type: "tool_start",
          toolCallId: id,
          toolName: name,
          arguments: args,
          ...parent,
        });
      }
    }
    const output = state.metadata?.output;
    if (!ended && value.tool === "bash" && typeof output === "string") {
      // Each update repeats the output so far, from its tail once that grows long.
      if (output.length > call.output.length && output.startsWith(call.output))
        events.push({
          type: "tool_output_delta",
          toolCallId: id,
          content: output.slice(call.output.length),
          ...parent,
        });
      call.output = output;
    }
    if (!ended || call.ended) return events;
    call.ended = true;
    if (questions) events.push(...endQuestions(value, questions));
    else events.push({ type: "tool_end", toolCallId: id, ...toolResult(value), ...parent });
    return events;
  }

  /** Show a live question before the CLI marks its call running. */
  function question({ tool: native, questions }: QuestionRequest): {
    toolCallIds: string[];
    events: SessionEvent[];
  } {
    const id = (native && callParts.get(`${native.messageID}:${native.callID}`)) ?? native?.callID;
    if (!id) return { toolCallIds: [], events: [] };
    const call = calls.get(id) ?? { started: false, ended: false, output: "" };
    calls.set(id, call);
    const events = call.started ? [] : [...completeBeforeCall(), ...startQuestions(id, questions)];
    call.started = true;
    return { toolCallIds: questions.map((_, index) => questionCallId(id, index)), events };
  }

  /** Complete text that a stopped turn left open. */
  function flush(): SessionEvent[] {
    const events: SessionEvent[] = [];
    for (const [id, text] of texts) {
      if (text.done || text.type !== "text") continue;
      text.done = true;
      events.push(...complete(id, text));
    }
    return events;
  }

  return { message, input, part, delta, question, flush };
}

/** Project stored messages, each subagent's under the call that started it. */
export function projectHistory(
  sessionId: string,
  messages: readonly StoredMessage[],
  children: Readonly<Record<string, readonly StoredMessage[]>> = {},
): SessionEvent[] {
  const projector = createProjector(sessionId);
  function project(stored: readonly StoredMessage[], root: boolean): SessionEvent[] {
    return stored.flatMap(({ info, parts }) => {
      // Statuses and the root's reasoning describe a running turn.
      const events: SessionEvent[] = projector
        .message(info)
        .filter((event) => event.type !== "status");
      if (root && info.role === "user") return [...events, ...projector.input(info, parts)];
      for (const part of parts) {
        if (part.type === "reasoning" && root) continue;
        const childId = part.type === "tool" ? childSessionId(part) : undefined;
        const projected = projector.part(
          // A turn that died with its process never closed its text.
          part.type === "text" ? { ...part, time: { start: 0, end: 1 } } : part,
        );
        const end = childId ? projected.findIndex(({ type }) => type === "tool_end") : -1;
        events.push(...projected.slice(0, end < 0 ? undefined : end));
        if (childId) events.push(...project(children[childId] ?? [], false));
        if (end >= 0) events.push(...projected.slice(end));
      }
      const error = root && info.role === "assistant" ? turnError(info.error, info.finish) : "";
      if (error) events.push({ type: "end", reason: "error", error });
      return events;
    });
  }
  return project(messages, true);
}

export function childSessionId(part: ToolPart): string | undefined {
  const id = part.tool === "task" ? part.state.metadata?.sessionId : undefined;
  return typeof id === "string" ? id : undefined;
}

/** What to show for a failed turn. A stopped one reports an error that isn't a failure. */
export function turnError(error?: NativeError, finish?: string): string | undefined {
  if (error?.name === "MessageAbortedError") return undefined;
  const text = error && (error.data?.message ?? error.name);
  const filtered = error?.name === "ContentFilterError" || finish === "content-filter";
  return providerRefusal({ text, finishReason: filtered ? "content_filter" : undefined }) ?? text;
}

function questionCallId(partId: string, index: number): string {
  return `${partId}:${index}`;
}

function readQuestions(input: ToolPart["state"]["input"]): NativeQuestion[] {
  return Array.isArray(input?.questions) ? (input.questions as NativeQuestion[]) : [];
}

export function toQuestion({ question, options, custom }: NativeQuestion): SessionQuestionBase {
  return {
    question,
    choices: options?.map(({ label }) => label),
    allowFreeform: custom !== false,
  };
}

function startQuestions(id: string, questions: readonly NativeQuestion[]): SessionEvent[] {
  return questions.map((question, index) => ({
    type: "tool_start",
    toolCallId: questionCallId(id, index),
    toolName: "ask_user",
    arguments: {},
    question: toQuestion(question),
  }));
}

function endQuestions({ id, state }: ToolPart, questions: readonly NativeQuestion[]) {
  const answers = (state.metadata?.answers ?? []) as string[][];
  return questions.flatMap((_, index): SessionEvent[] => {
    const toolCallId = questionCallId(id, index);
    const answer = answers[index]?.join(", ");
    return [
      ...(answer ? [{ type: "question_resolved" as const, toolCallId, answer }] : []),
      { type: "tool_end", toolCallId, success: state.status === "completed" },
    ];
  });
}

function todos({ state }: ToolPart): SessionEvent[] {
  const items = state.input?.todos;
  if (state.status !== "completed" || !Array.isArray(items)) return [];
  return [
    {
      type: "todos_patch",
      patches: [
        {
          type: "replace_all",
          items: (items as { content: string; status: string }[])
            .filter(({ status }) => status !== "cancelled")
            .map(({ content, status }, index) => ({
              id: `opencode-todo-${index}`,
              title: content,
              status:
                status === "completed"
                  ? "done"
                  : status === "in_progress"
                    ? "in_progress"
                    : "pending",
            })),
        },
      ],
    },
  ];
}

/** The canonical name and arguments of a native call. */
function canonicalTool({ tool, state }: ToolPart): {
  name: string;
  arguments: ToolCall["arguments"];
} {
  const input = (state.input ?? {}) as ToolCall["arguments"];
  const { filePath, ...rest } = input;
  switch (tool) {
    case "read":
    case "edit":
      return { name: tool, arguments: { path: filePath ?? "", ...rest } };
    case "write":
      return {
        name: "create",
        arguments: { path: filePath ?? "", file_text: input.content ?? "" },
      };
    case "apply_patch":
      return { name: "patch", arguments: { patch: input.patchText ?? "" } };
    case "task":
      return {
        name: "agent",
        arguments: { description: input.description ?? "", prompt: input.prompt ?? "" },
      };
    case "question":
      return { name: "ask_user", arguments: {} };
    case "webfetch":
      return { name: "fetch", arguments: input };
    case "websearch":
      return { name: "web_search", arguments: input };
    case "skill":
      return { name: "skill", arguments: { skill: input.name ?? "" } };
    default:
      return {
        name: tool.startsWith(TOY_BOX_PREFIX) ? tool.slice(TOY_BOX_PREFIX.length) : tool,
        arguments: input,
      };
  }
}

function toolResult({
  tool,
  state,
}: ToolPart): Omit<Extract<SessionEvent, { type: "tool_end" }>, "type" | "toolCallId"> {
  const { metadata = {}, attachments = [] } = state;
  if (state.status === "error") return { success: false, result: state.error ?? "" };
  const images = readImages(attachments.map(({ mime, url }) => ({ mime, url })));
  const result = {
    success: true,
    result: state.output ?? "",
    ...(images.length ? { attachments: images } : {}),
  };
  switch (tool) {
    case "bash":
      // A command that was stopped or timed out has no exit code.
      return { ...result, success: metadata.exit === 0 };
    case "read": {
      // The model's copy numbers each line.
      const { text } = (metadata.display ?? {}) as { text?: unknown };
      return typeof text === "string" ? { ...result, result: text } : result;
    }
    case "edit":
      return typeof metadata.diff === "string" ? { ...result, details: metadata.diff } : result;
    case "apply_patch":
      return Array.isArray(metadata.files)
        ? { ...result, details: (metadata.files as PatchedFile[]).map(fileDiff).join("\n") }
        : result;
    case "task":
      return {
        ...result,
        result:
          /<task_result>\n?([\s\S]*?)\n?<\/task_result>/.exec(result.result)?.[1] ?? result.result,
      };
    default:
      return result;
  }
}

type PatchedFile = { filePath: string; movePath?: string; type: string; patch: string };

/** One file's part of a unified diff. The CLI's own names the same path on both sides. */
function fileDiff({ filePath, movePath, type, patch }: PatchedFile): string {
  const target = movePath ?? filePath;
  return `diff --git ${filePath} ${target}\n${patch
    .replace(/^--- .*$/m, () => `--- ${type === "add" ? "/dev/null" : filePath}`)
    .replace(/^\+\+\+ .*$/m, () => `+++ ${type === "delete" ? "/dev/null" : target}`)}`;
}
