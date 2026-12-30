// Plays each message as a script, so a turn needs no model, credentials, or CLI: a line
// `/tool <name> <JSON arguments>` calls that session tool, and any other text is echoed back.

import type { JSONType } from "zod";
import { areModelConfigurationsEqual, type ModelConfiguration } from "@providers/model";
import type { SessionEvent, SessionMessage } from "@sessions/model";
import {
  SessionConnectionUnavailableError,
  type SessionConfiguration,
  type SessionConnection,
} from "@providers/server/provider";
import { appendRecord, projectScriptedRecord, type ScriptedRecord } from "./history";

type Step =
  | { type: "say"; content: string }
  | { type: "tool"; name: string; arguments: { [key: string]: JSONType } };

const TOOL_LINE = /^\/tool\s+(\S+)\s*(.*)$/;

/** Consecutive plain lines echo as one message; a tool line with invalid arguments says why. */
export function parseScript(text: string): Step[] {
  const steps: Step[] = [];
  const say = (line: string) => {
    const last = steps.at(-1);
    if (last?.type === "say") last.content += `\n${line}`;
    else steps.push({ type: "say", content: line });
  };
  for (const line of text.trim().split("\n")) {
    const match = TOOL_LINE.exec(line.trim());
    if (!match) {
      if (line.trim() || steps.at(-1)?.type === "say") say(line);
      continue;
    }
    const [, name, json] = match;
    try {
      const args: unknown = json ? JSON.parse(json) : {};
      if (typeof args !== "object" || args === null || Array.isArray(args))
        throw new Error("arguments must be a JSON object");
      steps.push({ type: "tool", name: name!, arguments: args as { [key: string]: JSONType } });
    } catch (error) {
      steps.push({
        type: "say",
        content: `Invalid arguments for ${name}: ${(error as Error).message}`,
      });
    }
  }
  return steps;
}

export class ScriptedConnection implements SessionConnection {
  readonly #listeners = new Set<(event: SessionEvent) => void>();
  readonly #configuration: SessionConfiguration;
  #model: ModelConfiguration | undefined;
  #recordedModel: ModelConfiguration | undefined;
  #turns = Promise.resolve();
  // Abort ends the turns already sent; each turn plays only while its generation is current.
  #generation = 0;
  #connected = true;

  constructor(
    readonly nativeId: string,
    configuration: SessionConfiguration,
    recordedModel?: ModelConfiguration,
  ) {
    this.#configuration = configuration;
    this.#model = configuration.model ?? recordedModel;
    this.#recordedModel = recordedModel;
  }

  onEvent(listener: (event: SessionEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async send(message: SessionMessage): Promise<void> {
    if (!this.#connected) throw new SessionConnectionUnavailableError("Scripted disconnected.");
    const generation = this.#generation;
    this.#turns = this.#turns.then(() =>
      this.#play(message, generation).catch((error: unknown) =>
        this.#emit({ type: "end", reason: "error", error: String(error) }),
      ),
    );
  }

  async setModel(model: ModelConfiguration): Promise<void> {
    this.#model = model;
  }

  async answerQuestion(): Promise<boolean> {
    return false;
  }

  async abort(): Promise<void> {
    this.#generation++;
    await this.#turns;
  }

  async disconnect(): Promise<void> {
    this.#connected = false;
    await this.abort();
  }

  async #play(message: SessionMessage, generation: number): Promise<void> {
    if (generation !== this.#generation) return;
    if (this.#model && !areModelConfigurationsEqual(this.#model, this.#recordedModel)) {
      this.#recordedModel = this.#model;
      await this.#record({ type: "model", model: this.#model });
    }
    const timestamp = new Date().toISOString();
    await this.#record(
      message.role === "user"
        ? { type: "user", content: message.content, timestamp }
        : { type: "system", content: message.content, timestamp },
      message.clientId,
    );
    for (const step of parseScript(message.role === "user" ? message.content : message.prompt)) {
      if (generation !== this.#generation) break;
      if (step.type === "say") {
        await this.#record({
          type: "assistant",
          messageId: crypto.randomUUID(),
          content: step.content,
        });
        continue;
      }
      const toolCallId = crypto.randomUUID();
      await this.#record({
        type: "tool_call",
        toolCallId,
        toolName: step.name,
        arguments: step.arguments,
      });
      const outcome = await this.#call(step);
      await this.#record({
        type: "tool_result",
        toolCallId,
        success: outcome.success,
        result: outcome.result,
      });
      if (outcome.terminal) break;
    }
    await this.#record({ type: "idle" });
  }

  /** A rejection becomes a failed call carrying its message, as every provider reports it. */
  async #call(step: Extract<Step, { type: "tool" }>) {
    const tool = this.#configuration.tools.find(({ name }) => name === step.name);
    try {
      if (!tool) throw new Error(`Unknown tool: ${step.name}.`);
      const result = await tool.handler(step.arguments);
      return { success: true, result, terminal: tool.isTerminal };
    } catch (error) {
      return { success: false, result: error instanceof Error ? error.message : String(error) };
    }
  }

  async #record(record: ScriptedRecord, clientId?: string): Promise<void> {
    await appendRecord(this.nativeId, record);
    for (const event of projectScriptedRecord(record))
      this.#emit(
        clientId && (event.type === "user_message" || event.type === "system_message")
          ? { ...event, clientId }
          : event,
      );
  }

  #emit(event: SessionEvent): void {
    for (const listener of this.#listeners) listener(event);
  }
}
