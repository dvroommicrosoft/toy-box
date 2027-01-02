// One CLI process speaking the Agent Client Protocol, JSON-RPC 2.0 over JSON lines. Each attached
// session owns a process, and catalog and history reads spawn short-lived ones. Reading never
// awaits a host handler, which may itself wait on the user.
import { homedir } from "node:os";
import {
  SessionConnectionUnavailableError,
  SessionNotFoundError,
} from "@providers/server/provider";
import { findCli } from "@providers/server/cli";
import { sharedSet } from "@/shared/server/processState";
import { stopProcess } from "@/shared/server/stopProcess";
import { userEnvironment } from "@/shared/server/userEnvironment";
import type { AcpMethods, AcpRequest, SessionNotification } from "./protocol";

// ACP's resource-not-found code.
const MISSING_SESSION = -32002;

const liveClients = sharedSet<AcpClient>("acp-clients");

/** A CLI that serves ACP. */
export type AcpAgent = {
  /** The provider's ID, which is also its executable's name. */
  id: string;
  /** The name errors show. */
  name: string;
  args: string[];
};

type Pending = {
  resolve: (result: never) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
};

export class AcpClient {
  /** The CLI's version, from its initialize response. */
  version?: string;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #prompts = 0;
  #retiring = false;
  #failure?: Error;
  #fragments: string[] = [];
  #notifications = new Set<(notification: SessionNotification) => void>();
  #requests = new Set<(request: AcpRequest) => boolean>();
  #closeListeners = new Set<(error: Error) => void>();
  #closed = Promise.withResolvers<void>();

  constructor(
    readonly agent: AcpAgent,
    private readonly write: (line: string) => void,
    private readonly terminate: () => Promise<void> = async () => {},
  ) {}

  /** Start and initialize a process. A CLI can treat its own directory as a workspace, so a
   *  session's process starts in the session's directory. */
  static async start(agent: AcpAgent, directory = homedir()): Promise<AcpClient> {
    const executable = findCli(agent.id);
    if (!executable) throw new Error(`Could not find ${agent.id}.`);
    const child = Bun.spawn([executable, ...agent.args], {
      cwd: directory,
      env: userEnvironment(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    const client = new AcpClient(
      agent,
      (line) => {
        void child.stdin.write(line);
        void child.stdin.flush();
      },
      () => stopProcess(child),
    );
    liveClients.add(client);
    const read = async () => {
      const decoder = new TextDecoder();
      for await (const chunk of child.stdout)
        client.receive(decoder.decode(chunk, { stream: true }));
    };
    void read()
      .catch(console.error)
      .then(async () => client.close(new Error(`${agent.name} exited (${await child.exited}).`)))
      .catch(console.error);
    try {
      const { agentInfo } = await client.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
        },
      });
      client.version = agentInfo?.version;
    } catch (error) {
      await client.close();
      throw error;
    }
    return client;
  }

  request<K extends keyof AcpMethods>(
    method: K,
    params: AcpMethods[K]["params"],
  ): Promise<AcpMethods[K]["result"]> {
    if (this.#failure)
      return Promise.reject(new SessionConnectionUnavailableError(this.#failure.message));
    const id = this.#nextId++;
    // A prompt answers when its turn ends, however long that takes.
    const prompt = method === "session/prompt";
    if (prompt) this.#prompts++;
    return new Promise<AcpMethods[K]["result"]>((resolve, reject) => {
      const timer = prompt
        ? undefined
        : setTimeout(() => {
            this.#pending.delete(id);
            reject(new Error(`${this.agent.name} ${method} timed out.`));
          }, 120_000);
      timer?.unref();
      this.#pending.set(id, { resolve, reject, timer });
      this.#send({ id, method, params });
    }).finally(() => {
      if (prompt && --this.#prompts === 0 && this.#retiring) void this.close();
    });
  }

  notify(method: "session/cancel", params: { sessionId: string }): void {
    this.#send({ method, params });
  }

  respond(id: AcpRequest["id"], result: unknown): void {
    this.#send({ id, result });
  }

  onNotification(listener: (notification: SessionNotification) => void): () => void {
    this.#notifications.add(listener);
    return () => this.#notifications.delete(listener);
  }

  onRequest(listener: (request: AcpRequest) => boolean): () => void {
    this.#requests.add(listener);
    return () => this.#requests.delete(listener);
  }

  onClose(listener: (error: Error) => void): () => void {
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  get closed(): boolean {
    return this.#failure !== undefined;
  }

  /** Close once no turn runs, at once when none does; resolves once closed. */
  closeWhenIdle(): Promise<void> {
    this.#retiring = true;
    if (this.#prompts === 0) void this.close();
    return this.#closed.promise;
  }

  async close(error = new Error(`${this.agent.name} closed.`)): Promise<void> {
    if (this.#failure) return this.#closed.promise;
    this.#failure = error;
    liveClients.delete(this);
    for (const { reject, timer } of this.#pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.#pending.clear();
    for (const listener of this.#closeListeners) listener(error);
    await this.terminate();
    this.#closed.resolve();
  }

  /** @internal Stream framing seam, also used by tests. */
  receive(chunk: string): void {
    const lines = chunk.split("\n");
    const rest = lines.pop()!;
    if (lines.length) {
      lines[0] = this.#fragments.join("") + lines[0];
      this.#fragments = [];
    }
    if (rest) this.#fragments.push(rest);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        this.#dispatch(JSON.parse(line));
      } catch (error) {
        console.warn(`${this.agent.name} sent an unreadable message:`, error);
      }
    }
  }

  #dispatch(message: {
    id?: string | number;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code: number; message: string };
  }): void {
    const { id, method } = message;
    if (method) {
      if (id === undefined) {
        if (method === "session/update")
          for (const listener of this.#notifications)
            listener(message.params as SessionNotification);
      } else if (![...this.#requests].some((listener) => listener(message as AcpRequest))) {
        this.#send({ id, error: { code: -32601, message: `Unsupported request: ${method}` } });
      }
      return;
    }
    const pending = this.#pending.get(id as number);
    if (!pending) return;
    this.#pending.delete(id as number);
    clearTimeout(pending.timer);
    if (!message.error) pending.resolve(message.result as never);
    else if (message.error.code === MISSING_SESSION) {
      pending.reject(new SessionNotFoundError(message.error.message.split(": ").at(-1)!));
    } else pending.reject(new Error(message.error.message));
  }

  #send(message: object): void {
    if (this.#failure) return;
    try {
      this.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    } catch (error) {
      void this.close(error instanceof Error ? error : new Error(String(error)));
    }
  }
}

/** Replace `id`'s processes on another CLI version as their turns end; their sessions resume on
 *  the next. */
export async function replaceOutdatedAcpClients(id: string, version: string): Promise<boolean> {
  const outdated = clientsOf(id).filter((client) => client.version !== version);
  await Promise.all(outdated.map((client) => client.closeWhenIdle()));
  return outdated.length > 0;
}

export async function stopAcpClients(id: string): Promise<void> {
  await Promise.all(clientsOf(id).map((client) => client.close()));
}

function clientsOf(id: string): AcpClient[] {
  return [...liveClients].filter((client) => client.agent.id === id);
}
