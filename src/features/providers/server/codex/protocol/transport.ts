// Bidirectional JSONL RPC. Reading never awaits a host handler: handlers may
// issue their own RPC, and blocking the read loop would deadlock that response.
// One app-server is shared; when another Codex version is installed, it is replaced
// once no turn runs on it.
import { homedir } from "node:os";
import { userEnvironment } from "@/shared/server/userEnvironment";
import { sharedMap } from "@/shared/server/processState";
import { stopProcess } from "@/shared/server/stopProcess";
import type { CodexMethods, CodexNotifications, CodexServerRequests } from ".";
import {
  SessionConnectionUnavailableError,
  SessionNotFoundError,
} from "@providers/server/provider";

// App-server reports a missing thread only through these error messages.
const missingThread = /no rollout found|thread not found|thread not loaded/;

export type RpcRequest = {
  [M in keyof CodexServerRequests]: {
    id: string | number;
    method: M;
    params: CodexServerRequests[M]["params"];
  };
}[keyof CodexServerRequests];
export type RpcNotification = {
  [M in keyof CodexNotifications]: { method: M; params: CodexNotifications[M] };
}[keyof CodexNotifications];
type Pending = {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class CodexTransport {
  /** The app-server's Codex version, from its initialize response. */
  version?: string;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #notifications = new Set<(notification: RpcNotification) => void>();
  #requests = new Set<(request: RpcRequest) => boolean>();
  #closed = new Set<(error: Error) => void>();
  #failure?: Error;
  #fragments: string[] = [];
  /** Threads with a turn running or being started, the root's and subagents' alike. */
  #busyThreads = new Set<string>();
  /** Set by `closeWhenIdle`: the error to close with once the last turn ends. */
  #retiring?: Error;
  #closed$ = Promise.withResolvers<void>();

  constructor(
    private readonly write: (line: string) => void,
    private readonly terminate: () => Promise<void> = async () => {},
  ) {}

  request<K extends keyof CodexMethods>(
    method: K,
    params: CodexMethods[K]["params"],
  ): Promise<CodexMethods[K]["result"]> {
    if (this.#failure)
      return Promise.reject(new SessionConnectionUnavailableError(this.#failure.message));
    const id = this.#nextId++;
    const threadId = (params as { threadId?: string } | undefined)?.threadId;
    const startsTurn = method === "turn/start" && threadId !== undefined;
    if (startsTurn) this.#busyThreads.add(threadId);
    return new Promise<CodexMethods[K]["result"]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Codex ${method} timed out.`));
      }, 120_000);
      timer.unref();
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        this.write(JSON.stringify({ id, method, params }) + "\n");
      } catch (error) {
        void this.close(error instanceof Error ? error : new Error(String(error)));
      }
    }).catch((error: Error) => {
      if (startsTurn) this.#threadIdle(threadId);
      throw threadId && missingThread.test(error.message)
        ? new SessionNotFoundError(threadId)
        : error;
    });
  }

  notify(method: string): void {
    if (this.#failure) throw this.#failure;
    this.write(JSON.stringify({ method }) + "\n");
  }

  respond(id: string | number, result: unknown): void {
    if (!this.#failure) this.write(JSON.stringify({ id, result }) + "\n");
  }

  reject(id: string | number, message: string): void {
    if (!this.#failure) this.write(JSON.stringify({ id, error: { code: -32601, message } }) + "\n");
  }

  onNotification(listener: (notification: RpcNotification) => void): () => void {
    this.#notifications.add(listener);
    return () => this.#notifications.delete(listener);
  }

  onRequest(listener: (request: RpcRequest) => boolean): () => void {
    this.#requests.add(listener);
    return () => this.#requests.delete(listener);
  }

  onClose(listener: (error: Error) => void): () => void {
    this.#closed.add(listener);
    return () => this.#closed.delete(listener);
  }

  /** Close with `error` once no turn runs, at once when none does; resolves once closed. */
  closeWhenIdle(error: Error): Promise<void> {
    this.#retiring ??= error;
    if (this.#busyThreads.size === 0) void this.close(this.#retiring);
    return this.#closed$.promise;
  }

  get closed(): boolean {
    return this.#failure !== undefined;
  }

  /** @internal Stream framing seam, also used by protocol tests. */
  receive(chunk: string): void {
    let start = 0;
    for (;;) {
      // Scan only new text; assemble even a large history response just once.
      const newline = chunk.indexOf("\n", start);
      if (newline < 0) {
        if (start < chunk.length) this.#fragments.push(chunk.slice(start));
        return;
      }
      this.#fragments.push(chunk.slice(start, newline));
      const line = this.#fragments.join("").trim();
      this.#fragments = [];
      start = newline + 1;
      if (!line) continue;
      try {
        const value: unknown = JSON.parse(line);
        if (!value || typeof value !== "object") throw new Error("Invalid Codex RPC envelope.");
        const message = value as Record<string, unknown>;
        if (typeof message.method === "string") {
          if (typeof message.id === "string" || typeof message.id === "number") {
            const request = {
              id: message.id,
              method: message.method,
              params: message.params,
            } as RpcRequest;
            if (![...this.#requests].some((handle) => handle(request)))
              this.reject(request.id, `Unsupported Codex request: ${request.method}`);
          } else {
            const notification = {
              method: message.method,
              params: message.params,
            } as RpcNotification;
            if (notification.method === "turn/started")
              this.#busyThreads.add(notification.params.threadId);
            for (const listener of this.#notifications) listener(notification);
            if (notification.method === "turn/completed" || notification.method === "thread/closed")
              this.#threadIdle(notification.params.threadId);
          }
        } else if (typeof message.id === "number") {
          const pending = this.#pending.get(message.id);
          if (!pending) continue;
          this.#pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) {
            const error = message.error as { message?: string };
            pending.reject(new Error(error.message ?? "Codex request failed."));
          } else pending.resolve(message.result);
        }
      } catch (error) {
        void this.close(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    }
  }

  async close(error = new Error("Codex app-server disconnected.")): Promise<void> {
    if (this.#failure) return;
    this.#failure = error;
    this.#fragments = [];
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
    for (const listener of this.#closed) listener(error);
    this.#notifications.clear();
    this.#requests.clear();
    this.#closed.clear();
    await this.terminate();
    this.#closed$.resolve();
  }

  #threadIdle(threadId: string): void {
    this.#busyThreads.delete(threadId);
    if (this.#retiring && this.#busyThreads.size === 0) void this.close(this.#retiring);
  }
}

/** Every item of a cursor-paged read, requesting each page with the previous page's cursor. */
export async function* readPages<T>(
  read: (cursor: string | null) => Promise<{ data: T[]; nextCursor: string | null }>,
): AsyncGenerator<T> {
  let cursor: string | null = null;
  do {
    const page = await read(cursor);
    yield* page.data;
    cursor = page.nextCursor;
  } while (cursor);
}

const clients = sharedMap<Promise<CodexTransport>>("codex-clients");

export function startCodexClient(): Promise<CodexTransport> {
  const existing = clients.get("shared");
  if (existing) return existing;
  const promise = openCodexClient();
  clients.set("shared", promise);
  void promise.catch(() => {
    if (clients.get("shared") === promise) clients.delete("shared");
  });
  return promise;
}

async function openCodexClient(): Promise<CodexTransport> {
  const path = Bun.which("codex");
  if (!path)
    throw new Error("Install Codex with `npm i -g @openai/codex`, then run `codex login`.");
  const child = Bun.spawn([path, "app-server"], {
    cwd: homedir(),
    env: userEnvironment(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const transport = new CodexTransport(
    (line) => {
      void Promise.resolve(child.stdin.write(line)).catch((error) => transport.close(error));
      void Promise.resolve(child.stdin.flush()).catch((error) => transport.close(error));
    },
    () => stopProcess(child),
  );
  let stderr = "";
  void (async () => {
    for await (const chunk of child.stderr.pipeThrough(new TextDecoderStream()))
      stderr = (stderr + chunk).slice(-4096);
  })();
  void (async () => {
    try {
      for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream()))
        transport.receive(chunk);
      const code = await child.exited;
      void transport.close(new Error(`Codex app-server exited (${code}). ${stderr.trim()}`));
    } catch (error) {
      void transport.close(error instanceof Error ? error : new Error(String(error)));
    }
  })();
  transport.onClose(() => {
    clients.delete("shared");
  });
  try {
    const { userAgent } = await transport.request("initialize", {
      clientInfo: { name: "toy_box", title: "Toy Box", version: "1.0.0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    transport.version = userAgentVersion(userAgent);
    transport.notify("initialized");
    return transport;
  } catch (error) {
    void transport.close();
    throw error;
  }
}

/** The user agent leads with `<originator>/<version>`, such as `toy_box/0.170.0 (Mac OS 15.5; arm64)`. */
export function userAgentVersion(userAgent: string): string | undefined {
  return userAgent.match(/^[^/\s]+\/(\S+)/)?.[1];
}

/**
 * Close the shared app-server when its version isn't `installedVersion`, so the next caller spawns
 * the installed one. Running turns finish first: it closes when the last one ends, and idle sessions
 * resume on the new app-server at their next send. Resolves whether one was replaced, once it is;
 * an app-server that isn't running or already matches is left alone.
 */
export async function replaceOutdatedCodexClient(installedVersion: string): Promise<boolean> {
  const transport = await clients.get("shared")?.catch(() => undefined);
  if (!transport || transport.closed || transport.version === installedVersion) return false;
  console.info(
    `Replacing the Codex app-server ${transport.version ?? "(unknown version)"} with ${installedVersion} once no turn runs.`,
  );
  await transport.closeWhenIdle(
    new Error("The Codex app-server was replaced by the installed version."),
  );
  return true;
}

export async function stopCodexClient(): Promise<void> {
  const pending = clients.get("shared");
  clients.delete("shared");
  if (pending) await (await pending).close();
}
