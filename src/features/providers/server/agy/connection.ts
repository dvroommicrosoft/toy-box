import type { ModelConfiguration } from "@providers/model";
import {
  SessionConnectionUnavailableError,
  type SessionConnection,
} from "@providers/server/provider";
import { providerRefusal } from "@providers/server/refusal";
import type { SessionEvent, SessionMessage } from "@sessions/model";
import type { SessionQuestionAnswer } from "@sessions/model/protocol";
import type { AcpClient } from "../acp/client";
import { decodeInput, encodeInput } from "./messages";
import { nativeModelId } from "./models";
import { agyTool, createAgyProjector, questionCallId } from "./projector";
import type { AcpRequest, ElicitationProperty, SessionNotification } from "../acp/protocol";

/** One question in an elicitation, which takes every answer in one response. */
type PendingQuestion = {
  field: string;
  property: ElicitationProperty;
  toolCallId: string;
  batch: { rpcId: AcpRequest["id"]; size: number; content: Record<string, unknown> };
};

export class AgyConnection implements SessionConnection {
  #listeners = new Set<(event: SessionEvent) => void>();
  #dispose: (() => void)[];
  #project = createAgyProjector();
  #questions = new Map<string, PendingQuestion>();
  /** The latest prompt of the running turn. Steering answers the one before it at once. */
  #turn?: { done: ReturnType<typeof Promise.withResolvers<void>>; latest: number };
  /** A terminal tool that succeeded, whose recorded result ends the turn. */
  #terminal?: string;
  #disconnected = false;

  constructor(
    private readonly client: AcpClient,
    readonly nativeId: string,
    private model: ModelConfiguration | undefined,
    private readonly allowUserQuestions: boolean,
    private readonly tools: { dispose(): void },
  ) {
    this.#dispose = [
      client.onNotification((notification) => this.#notification(notification)),
      client.onRequest((request) => this.#request(request)),
      // An idle session resumes at its next send, so only a running turn ends with its process.
      client.onClose((error) => {
        this.#cancelQuestions();
        const turn = this.#turn;
        if (!turn) return;
        this.#finish(turn, error.message);
      }),
    ];
  }

  /** The terminal tool handler's signal. */
  terminate(tool: string): void {
    this.#terminal = tool;
  }

  onEvent(listener: (event: SessionEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async send(message: SessionMessage): Promise<void> {
    if (this.#disconnected || this.client.closed)
      throw new SessionConnectionUnavailableError("Antigravity session disconnected.");
    if (message.immediate && !this.#turn)
      throw new Error("The Antigravity turn has ended. Send this message as a new turn.");
    const turn = (this.#turn ??= { done: Promise.withResolvers<void>(), latest: 0 });
    const prompt = ++turn.latest;
    this.#terminal = undefined;
    // The CLI never echoes live input.
    for (const event of this.#project.flush()) this.#emit(event);
    const identity = { clientId: message.clientId, timestamp: new Date().toISOString() };
    this.#emit(
      message.role === "system"
        ? { type: "system_message", content: message.content, ...identity }
        : decodeInput(message.content, identity, message.attachments),
    );
    if (this.model) this.#emit({ type: "model_changed", model: this.model });
    this.#emit({ type: "status", status: "thinking" });
    void this.client
      .request("session/prompt", { sessionId: this.nativeId, prompt: encodeInput(message) })
      .then(
        ({ stopReason }) => {
          if (this.#turn !== turn || prompt !== turn.latest) return;
          this.#finish(turn, providerRefusal({ stopReason }));
        },
        (error: Error) => {
          if (this.#turn !== turn || prompt !== turn.latest) return;
          this.#finish(turn, providerRefusal({ text: error.message }) ?? error.message);
        },
      );
  }

  async setModel(model: ModelConfiguration): Promise<void> {
    await this.client.request("session/set_model", {
      sessionId: this.nativeId,
      modelId: nativeModelId(model),
    });
    this.model = model;
  }

  async answerQuestion({ requestId, answer }: SessionQuestionAnswer): Promise<boolean> {
    const question = this.#questions.get(requestId);
    if (!question) return false;
    this.#questions.delete(requestId);
    const { batch, field, property } = question;
    const options = property.oneOf ?? property.items?.anyOf ?? property.items?.oneOf;
    const option = options?.find(({ title }) => title === answer)?.const;
    if (option === undefined) batch.content[`${field}_other`] = answer;
    else batch.content[field] = property.type === "array" ? [option] : option;
    batch.size--;
    this.#emit({ type: "question_resolved", toolCallId: question.toolCallId, answer });
    if (batch.size === 0)
      this.client.respond(batch.rpcId, { action: "accept", content: batch.content });
    return true;
  }

  async abort(): Promise<void> {
    const turn = this.#turn;
    this.#cancelQuestions();
    if (!turn) return;
    this.client.notify("session/cancel", { sessionId: this.nativeId });
    await turn.done.promise;
  }

  async disconnect(): Promise<void> {
    if (this.#disconnected) return;
    this.#disconnected = true;
    for (const dispose of this.#dispose) dispose();
    this.#listeners.clear();
    this.#turn?.done.resolve();
    this.tools.dispose();
    await this.client.close();
  }

  #emit(event: SessionEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  #finish(turn: { done: ReturnType<typeof Promise.withResolvers<void>> }, error?: string): void {
    this.#turn = undefined;
    this.#cancelQuestions();
    for (const event of this.#project.flush()) this.#emit(event);
    this.#emit(error ? { type: "end", reason: "error", error } : { type: "end", reason: "idle" });
    turn.done.resolve();
  }

  #notification({ sessionId, update }: SessionNotification): void {
    if (sessionId !== this.nativeId) return;
    for (const event of this.#project.project(update)) this.#emit(event);
    // ACP has no terminal-tool flag, so cancel once the CLI has recorded the result.
    if (
      update.sessionUpdate === "tool_call_update" &&
      update.status === "completed" &&
      agyTool(update).name === this.#terminal
    ) {
      this.#terminal = undefined;
      this.client.notify("session/cancel", { sessionId });
    }
  }

  #request(request: AcpRequest): boolean {
    if (request.method === "session/request_permission") {
      const allow = request.params.options.find((option) => option.kind.startsWith("allow"));
      if (!allow) return false;
      this.client.respond(request.id, {
        outcome: { outcome: "selected", optionId: allow.optionId },
      });
      return true;
    }
    if (request.method !== "elicitation/create") return false;
    const { toolCallId, requestedSchema } = request.params;
    const fields = Object.entries(requestedSchema.properties).filter(
      ([field]) => !field.endsWith("_other"),
    );
    if (!this.allowUserQuestions || !fields.length) {
      this.client.respond(request.id, { action: "decline" });
      return true;
    }
    const batch = { rpcId: request.id, size: fields.length, content: {} };
    for (const [index, [field, property]] of fields.entries()) {
      const requestId = `agy:${toolCallId}:${field}`;
      const id = questionCallId(toolCallId, index);
      const options = property.oneOf ?? property.items?.anyOf ?? property.items?.oneOf;
      this.#questions.set(requestId, { field, property, toolCallId: id, batch });
      this.#emit({
        type: "question_requested",
        toolCallId: id,
        requestId,
        question: {
          question: property.title ?? "",
          choices: options?.map((option) => option.title),
          allowFreeform: true,
        },
      });
    }
    return true;
  }

  /** Unanswered questions are cancelled with their native request. */
  #cancelQuestions(): void {
    const answered = new Set<AcpRequest["id"]>();
    for (const [requestId, { toolCallId, batch }] of this.#questions) {
      this.#questions.delete(requestId);
      this.#emit({ type: "question_cancelled", toolCallId });
      if (!answered.has(batch.rpcId)) this.client.respond(batch.rpcId, { action: "cancel" });
      answered.add(batch.rpcId);
    }
  }
}
