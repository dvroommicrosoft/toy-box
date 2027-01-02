// One projector for live ACP updates and the replay of `session/load`. Live text arrives in
// chunks and replayed text whole; either way a message completes when something else follows it.
import type { SessionEvent, SessionQuestionBase, ToolCall } from "@sessions/model";
import type { Attachment } from "@/shared/attachments/model";
import { decodeInput } from "./messages";
import { parseModelId } from "./models";
import type { AcpToolCall, SessionUpdate } from "../acp/protocol";

/** What replay omits and the transcript records, each list in native order. */
export type AgyHistoryDetails = {
  inputs: { timestamp?: string; model?: string; attachments?: Attachment[] }[];
  /** The answers to each `ask_question` call, absent where the user skipped. */
  answers: (string | undefined)[][];
};

/** A Toy Box tool's name, from the alias the CLI gives it: `mcp_toybox[_<hex>]_<name>`. */
const TOY_BOX_TOOL = /^mcp_toybox_(?:[0-9a-f]{8}_)?/;

export function createAgyProjector(history?: AgyHistoryDetails) {
  const calls = new Map<string, { name: string; ended: boolean }>();
  let message: { id?: string; content: string } | undefined;
  let inputIndex = 0;
  let questionIndex = 0;
  let model: string | undefined;

  function flush(): SessionEvent[] {
    if (!message) return [];
    const { id, content } = message;
    message = undefined;
    return [{ type: "assistant_message", content, ...(id ? { messageId: id } : {}) }];
  }

  function project(update: SessionUpdate): SessionEvent[] {
    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        if (update.content.type !== "text") return [];
        const input = history?.inputs[inputIndex++];
        const events = flush();
        events.push(
          decodeInput(
            update.content.text,
            input?.timestamp ? { timestamp: input.timestamp } : {},
            input?.attachments,
          ),
        );
        if (input?.model && input.model !== model) {
          model = input.model;
          events.push({ type: "model_changed", model: parseModelId(model) });
        }
        return events;
      }
      case "agent_message_chunk": {
        if (update.content.type !== "text") return [];
        const events = message && message.id !== update.messageId ? flush() : [];
        // A message that follows a tool call starts with blank lines.
        const text = message ? update.content.text : update.content.text.replace(/^\n+/, "");
        if (!text) return events;
        message ??= { id: update.messageId, content: "" };
        message.content += text;
        events.push({
          type: "delta",
          content: text,
          ...(message.id ? { messageId: message.id } : {}),
        });
        return events;
      }
      case "tool_call":
      case "tool_call_update":
        return [...flush(), ...projectToolCall(update)];
      case "usage_update":
        return [
          {
            type: "context_usage_changed",
            usage: { tokens: update.used, tokenWindow: update.size },
          },
        ];
      case "session_info_update":
        return update.title ? [{ type: "session_title_changed", title: update.title }] : [];
      default:
        return [];
    }
  }

  function projectToolCall(update: AcpToolCall): SessionEvent[] {
    const { toolCallId, status } = update;
    const ended = status === "completed" || status === "failed";
    const events: SessionEvent[] = [];
    let call = calls.get(toolCallId);
    if (!call) {
      const tool = agyTool(update);
      calls.set(toolCallId, (call = { name: tool.name, ended: false }));
      if (tool.name === "ask_user") {
        const answers = history?.answers[questionIndex++] ?? [];
        for (const [index, question] of agyQuestions(update).entries()) {
          const id = questionCallId(toolCallId, index);
          events.push({
            type: "tool_start",
            toolCallId: id,
            toolName: tool.name,
            arguments: {},
            question,
          });
          const answer = answers[index];
          if (answer !== undefined)
            events.push({ type: "question_resolved", toolCallId: id, answer });
        }
      } else {
        events.push({
          type: "tool_start",
          toolCallId,
          toolName: tool.name,
          arguments: tool.arguments,
        });
      }
    }
    if (!ended || call.ended) return events;
    call.ended = true;
    if (call.name === "ask_user") {
      for (const index of agyQuestions(update).keys())
        events.push({
          type: "tool_end",
          toolCallId: questionCallId(toolCallId, index),
          success: status === "completed",
        });
    } else events.push({ type: "tool_end", toolCallId, ...toolResult(update) });
    return events;
  }

  return { project, flush };
}

export function questionCallId(toolCallId: string, index: number): string {
  return `${toolCallId}:${index}`;
}

/** The canonical name and arguments of a native call. */
export function agyTool({ name, rawInput = {} }: Pick<AcpToolCall, "name" | "rawInput">): {
  name: string;
  arguments: ToolCall["arguments"];
} {
  const { toolSummary, ...input } = rawInput as ToolCall["arguments"];
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  switch (name) {
    case "run_command": {
      const command = text(input.CommandLine);
      return {
        name: "bash",
        arguments: {
          command,
          description: text(toolSummary) || `Run ${command.split("\n", 1)[0]}`,
        },
      };
    }
    case "read_file":
      return { name: "read", arguments: { path: input.Path ?? "" } };
    case "edit_file":
      return { name: "edit", arguments: { path: input.Path ?? "" } };
    case "write_file":
      return {
        name: "create",
        arguments: { path: input.Path ?? "", file_text: input.Content ?? "" },
      };
    case "ask_question":
      return { name: "ask_user", arguments: {} };
    case "invoke_subagent":
      return {
        name: "agent",
        arguments: { description: input.Role ?? "", prompt: input.Prompt ?? "" },
      };
    case "call_mcp_tool": {
      const server = text(input.ServerName);
      const tool = text(input.ToolName);
      return {
        name: server === "toybox" ? tool : `${server}/${tool}`,
        arguments: (input.Arguments ?? {}) as ToolCall["arguments"],
      };
    }
    default:
      return { name: name.replace(TOY_BOX_TOOL, ""), arguments: input };
  }
}

function agyQuestions({ rawInput }: AcpToolCall): SessionQuestionBase[] {
  const { questions = [] } = (rawInput ?? {}) as {
    questions?: { question: string; options?: string[] }[];
  };
  return questions.map(({ question, options }) => ({
    question,
    choices: options,
    allowFreeform: true,
  }));
}

function toolResult({
  status,
  rawOutput,
  content = [],
}: AcpToolCall): Pick<
  Extract<SessionEvent, { type: "tool_end" }>,
  "success" | "result" | "details"
> {
  const diffs = content.filter((part) => part.type === "diff");
  if (diffs.length)
    return {
      success: status === "completed",
      result: diffs.map(({ path }) => path).join("\n"),
      details: diffs.map(unifiedDiff).join("\n"),
    };
  const command = rawOutput as { output?: unknown; exit_code?: number } | undefined;
  const text =
    typeof command?.output === "string"
      ? command.output.replaceAll("\r\n", "\n")
      : content
          .flatMap((part) =>
            part.type === "content" && part.content.type === "text" ? [part.content.text] : [],
          )
          .join("\n") || (typeof rawOutput === "string" ? rawOutput : "");
  return { success: status === "completed" && !command?.exit_code, result: text };
}

/** ACP reports a change as both texts; Session edit tools expose a unified diff. */
function unifiedDiff({
  path,
  oldText,
  newText,
}: {
  path: string;
  oldText?: string;
  newText: string;
}): string {
  const before = splitLines(oldText ?? "");
  const after = splitLines(newText);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  const lines = [
    ...before.slice(Math.max(0, start - 3), start).map((line) => ` ${line}`),
    ...before.slice(start, before.length - end).map((line) => `-${line}`),
    ...after.slice(start, after.length - end).map((line) => `+${line}`),
    ...before.slice(before.length - end, before.length - end + 3).map((line) => ` ${line}`),
  ];
  return `--- ${oldText === undefined ? "/dev/null" : path}\n+++ ${path}\n@@ @@\n${lines.join("\n")}\n`;
}

function splitLines(text: string): string[] {
  return text ? text.replace(/\n$/, "").split("\n") : [];
}
