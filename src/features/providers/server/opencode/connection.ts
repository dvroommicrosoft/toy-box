import type { ModelConfiguration } from "@providers/model";
import {
  SessionConnectionUnavailableError,
  SessionTurnEndedError,
  type SessionConnection,
} from "@providers/server/provider";
import type { SessionEvent, SessionMessage } from "@sessions/model";
import type { SessionQuestionAnswer } from "@sessions/model/protocol";
import type { OpenCodeClient } from "./client";
import { decodeInput, encodeInput } from "./messages";
import { toModelReference } from "./models";
import { createProjector, toQuestion, TOY_BOX_PREFIX, turnError } from "./projector";
import type { OpenCodeEvent, QuestionRequest } from "./protocol";

type Turn = {
  done: ReturnType<typeof Promise.withResolvers<void>>;
  release: () => void;
  /** The CLI is working on this turn, so its next idle can end it. */
  busy: boolean;
  stopping: boolean;
  error?: string;
};

/** One question in a request, which takes every answer in one reply. */
type PendingQuestion = {
  index: number;
  toolCallId: string;
  batch: { id: string; open: number; answers: string[][] };
};

export type ConnectionSetup = {
  nativeId: string;
  model?: ModelConfiguration;
  /** Instructions the CLI takes with each prompt. */
  system: string;
  allowUserQuestions: boolean;
  windows?: ReadonlyMap<string, number>;
  tools: { dispose(): void };
};

export class OpenCodeConnection implements SessionConnection {
  readonly nativeId: string;
  #listeners = new Set<(event: SessionEvent) => void>();
  #dispose: (() => void)[];
  #projector: ReturnType<typeof createProjector>;
  #model?: ModelConfiguration;
  /** Submissions the CLI hasn't echoed yet, in order. */
  #inputs: SessionMessage[] = [];
  #questions = new Map<string, PendingQuestion>();
  #turn?: Turn;
  /** A terminal tool that succeeded, whose recorded result ends the turn. */
  #terminal?: string;
  #disconnected = false;

  constructor(
    private readonly client: OpenCodeClient,
    private readonly setup: ConnectionSetup,
  ) {
    this.nativeId = setup.nativeId;
    this.#model = setup.model;
    this.#projector = createProjector(setup.nativeId, {
      takeInput: () => this.#inputs.shift(),
      windows: setup.windows,
    });
    this.#dispose = [
      client.onEvent((event) => this.#receive(event)),
      // An idle session resumes at its next send, so only a running turn ends with its process.
      client.onClose((error) => this.#finish(error.message)),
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
      throw new SessionConnectionUnavailableError("OpenCode session disconnected.");
    if (message.immediate && !this.#turn)
      throw new SessionTurnEndedError("The OpenCode turn has ended.");
    const started = !this.#turn;
    const turn = (this.#turn ??= {
      done: Promise.withResolvers<void>(),
      release: this.client.hold(),
      busy: false,
      stopping: false,
    });
    this.#terminal = undefined;
    this.#inputs.push(message);
    const { variant, ...model } = this.#model ? toModelReference(this.#model) : {};
    try {
      await this.#post(`/session/${this.nativeId}/prompt_async`, {
        ...(this.#model ? { model, variant } : {}),
        system: this.setup.system,
        parts: encodeInput(message),
      });
    } catch (error) {
      this.#inputs = this.#inputs.filter((input) => input !== message);
      if (started && this.#turn === turn) {
        this.#turn = undefined;
        turn.release();
        turn.done.resolve();
      }
      throw error;
    }
  }

  async setModel(model: ModelConfiguration): Promise<void> {
    this.#model = model;
  }

  async answerQuestion({ requestId, answer }: SessionQuestionAnswer): Promise<boolean> {
    const question = this.#questions.get(requestId);
    if (!question) return false;
    this.#questions.delete(requestId);
    const { batch, index, toolCallId } = question;
    batch.answers[index] = [answer];
    this.#emit({ type: "question_resolved", toolCallId, answer });
    if (--batch.open === 0)
      await this.#post(`/question/${batch.id}/reply`, { answers: batch.answers });
    return true;
  }

  async abort(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    this.#cancelQuestions();
    await this.#stop(turn);
    await turn.done.promise;
  }

  async disconnect(): Promise<void> {
    if (this.#disconnected) return;
    this.#disconnected = true;
    for (const dispose of this.#dispose) dispose();
    this.#listeners.clear();
    this.#turn?.done.resolve();
    this.setup.tools.dispose();
    await this.client.close();
  }

  #post(path: string, body?: unknown): Promise<unknown> {
    return this.client.request("POST", path, body);
  }

  #emit(...events: SessionEvent[]): void {
    for (const event of events) for (const listener of this.#listeners) listener(event);
  }

  async #stop(turn: Turn): Promise<void> {
    turn.stopping = true;
    await this.#post(`/session/${this.nativeId}/abort`);
  }

  #finish(error?: string): void {
    const turn = this.#turn;
    if (!turn) return;
    this.#turn = undefined;
    this.#cancelQuestions();
    // A prompt the CLI refused outright is never echoed.
    for (const input of this.#inputs.splice(0))
      this.#emit(
        input.role === "system"
          ? { type: "system_message", content: input.content, clientId: input.clientId }
          : decodeInput(
              input.content,
              { timestamp: new Date().toISOString(), clientId: input.clientId },
              input.attachments,
            ),
      );
    this.#emit(...this.#projector.flush());
    this.#emit(error ? { type: "end", reason: "error", error } : { type: "end", reason: "idle" });
    turn.done.resolve();
    turn.release();
  }

  #receive(event: OpenCodeEvent): void {
    switch (event.type) {
      case "message.updated":
        for (const projected of this.#projector.message(event.properties.info))
          // Another client can compact an idle session.
          if (this.#turn || projected.type !== "status") this.#emit(projected);
        return;
      case "message.part.updated": {
        const { part } = event.properties;
        for (const projected of this.#projector.part(part)) {
          this.#emit(projected);
          if (projected.type === "user_message" || projected.type === "system_message")
            this.#emit({ type: "status", status: "thinking" });
        }
        const turn = this.#turn;
        // The CLI recovers from some errors by itself, such as a full context.
        if (turn && part.sessionID === this.nativeId && part.type === "step-start")
          turn.error = undefined;
        // The CLI has no terminal-tool flag, so stop once it has recorded the result.
        if (
          turn &&
          this.#terminal &&
          part.type === "tool" &&
          part.tool === `${TOY_BOX_PREFIX}${this.#terminal}` &&
          part.state.status === "completed"
        ) {
          this.#terminal = undefined;
          void this.#stop(turn).catch(console.error);
        }
        return;
      }
      case "message.part.delta": {
        const { sessionID, partID, field, delta } = event.properties;
        if (field === "text") this.#emit(...this.#projector.delta(sessionID, partID, delta));
        return;
      }
      case "session.updated": {
        const { id, title } = event.properties.info;
        if (id === this.nativeId && title && !isDefaultTitle(title))
          this.#emit({ type: "session_title_changed", title });
        return;
      }
      case "session.status": {
        const { sessionID, status } = event.properties;
        const turn = this.#turn;
        if (sessionID !== this.nativeId || !turn || status.type === "idle") return;
        if (status.type === "retry") this.#emit({ type: "status", status: "retrying" });
        turn.busy = true;
        // This work began after the stop that should have covered it.
        if (turn.stopping) void this.#stop(turn).catch(console.error);
        return;
      }
      case "session.idle": {
        const turn = this.#turn;
        if (event.properties.sessionID !== this.nativeId || !turn?.busy) return;
        turn.busy = false;
        // A prompt sent as the turn ended starts more work, which ends it instead.
        if (!this.#inputs.length) this.#finish(turn.error);
        return;
      }
      case "session.error": {
        const { sessionID, error } = event.properties;
        const turn = this.#turn;
        const message = turnError(error);
        if (sessionID !== this.nativeId || !turn || !message) return;
        turn.error = message;
        if (!turn.busy) this.#finish(message);
        return;
      }
      case "question.asked":
        this.#ask(event.properties);
        return;
      case "permission.asked":
        // The owner's own CLI settings can still ask; Toy Box's trusted-owner policy allows it.
        void this.#post(`/permission/${event.properties.id}/reply`, { reply: "once" }).catch(
          console.error,
        );
    }
  }

  #ask(request: QuestionRequest): void {
    const { toolCallIds, events } =
      this.setup.allowUserQuestions && request.sessionID === this.nativeId
        ? this.#projector.question(request)
        : { toolCallIds: [], events: [] };
    if (!toolCallIds.length) {
      void this.#post(`/question/${request.id}/reject`).catch(console.error);
      return;
    }
    this.#emit(...events);
    const batch = { id: request.id, open: toolCallIds.length, answers: [] };
    for (const [index, toolCallId] of toolCallIds.entries()) {
      const requestId = `opencode:${request.id}:${index}`;
      this.#questions.set(requestId, { index, toolCallId, batch });
      this.#emit({
        type: "question_requested",
        toolCallId,
        requestId,
        question: toQuestion(request.questions[index]!),
      });
    }
  }

  /** The CLI drops its open questions with the turn that asked them. */
  #cancelQuestions(): void {
    for (const [requestId, { toolCallId }] of this.#questions) {
      this.#questions.delete(requestId);
      this.#emit({ type: "question_cancelled", toolCallId });
    }
  }
}

/** What the CLI calls a session until it has written a title. */
export function isDefaultTitle(title: string): boolean {
  return /^(New|Child) session - \d{4}-\d\d-\d\dT/.test(title);
}
