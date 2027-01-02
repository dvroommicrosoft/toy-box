// One `opencode serve` process, spoken to over loopback HTTP with its events on one SSE stream.
// Each attached session owns a process, because the CLI shares MCP servers between all sessions of
// a directory. History and metadata reads share one more.
import { homedir } from "node:os";
import { findCli } from "@providers/server/cli";
import {
  SessionConnectionUnavailableError,
  SessionNotFoundError,
} from "@providers/server/provider";
import { getProcessValue, sharedSet } from "@/shared/server/processState";
import { stopProcess } from "@/shared/server/stopProcess";
import { userEnvironment } from "@/shared/server/userEnvironment";
import type { OpenCodeEvent } from "./protocol";

const SUPPORTED_MAJOR = "1";
const START_TIMEOUT = 30_000;
const REQUEST_TIMEOUT = 120_000;

const liveClients = sharedSet<OpenCodeClient>("opencode-clients");
const reader = getProcessValue("opencode-reader", () => ({
  client: undefined as Promise<OpenCodeClient> | undefined,
}));

export type OpenCodeClientOptions = {
  directory?: string;
  allowUserQuestions?: boolean;
  skillDirectories?: readonly string[];
};

export class OpenCodeClient {
  version?: string;
  #holds = 0;
  #retiring = false;
  #failure?: Error;
  #listeners = new Set<(event: OpenCodeEvent) => void>();
  #closeListeners = new Set<(error: Error) => void>();
  #closed = Promise.withResolvers<void>();
  #stream = new AbortController();

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly terminate: () => Promise<void> = async () => {},
  ) {}

  static async start({
    directory = homedir(),
    allowUserQuestions = true,
    skillDirectories = [],
  }: OpenCodeClientOptions = {}): Promise<OpenCodeClient> {
    const executable = findCli("opencode");
    if (!executable) throw new Error("Could not find opencode.");
    const password = crypto.randomUUID();
    const child = Bun.spawn([executable, "serve", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: directory,
      env: {
        ...userEnvironment(),
        // The agent's shell inherits both, so neither may hold a Toy Box credential.
        OPENCODE_SERVER_PASSWORD: password,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          // Toy Box's trusted-owner policy: native tools never wait for approval.
          permission: { "*": "allow", ...(allowUserQuestions ? {} : { question: "deny" }) },
          skills: { paths: skillDirectories },
        }),
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const address = Promise.withResolvers<string>();
    address.promise.catch(() => {});
    const timer = setTimeout(
      () => address.reject(new Error("OpenCode did not start in time.")),
      START_TIMEOUT,
    );
    const read = async () => {
      const decoder = new TextDecoder();
      let output = "";
      let found = false;
      // Reading on keeps the pipe from filling.
      for await (const chunk of child.stdout) {
        if (found) continue;
        output += decoder.decode(chunk, { stream: true });
        const url = /listening on (http:\/\/\S+)\s/.exec(output)?.[1];
        if (url) {
          found = true;
          address.resolve(url);
        }
      }
    };
    let client: OpenCodeClient | undefined;
    void read()
      .catch(console.error)
      .then(async () => {
        const error = new Error(`OpenCode exited (${await child.exited}).`);
        address.reject(error);
        await client?.close(error);
      })
      .catch(console.error);
    try {
      const url = await address.promise;
      client = new OpenCodeClient(
        url,
        {
          authorization: `Basic ${btoa(`opencode:${password}`)}`,
          "x-opencode-directory": encodeURIComponent(directory),
        },
        () => stopProcess(child),
      );
      liveClients.add(client);
      const { version } = await client.request<{ version: string }>("GET", "/global/health");
      if (version.split(".", 1)[0] !== SUPPORTED_MAJOR)
        throw new Error(
          `Toy Box supports OpenCode ${SUPPORTED_MAJOR}.x, and ${version} is installed.`,
        );
      client.version = version;
      return client;
    } catch (error) {
      if (client) await client.close();
      else await stopProcess(child);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  get closed(): boolean {
    return !!this.#failure;
  }

  /** Whether new work may start on this process. */
  get usable(): boolean {
    return !this.#failure && !this.#retiring;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (this.#failure) throw new SessionConnectionUnavailableError(this.#failure.message);
    const response = await fetch(this.url + path, {
      method,
      headers: { ...this.headers, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    });
    const text = await response.text();
    if (!response.ok) {
      const sessionId = /^\/session\/([^/?]+)/.exec(path)?.[1];
      if (response.status === 404 && sessionId) throw new SessionNotFoundError(sessionId);
      throw new Error(
        errorMessage(text) ?? `OpenCode ${method} ${path} failed (${response.status}).`,
      );
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Receive events from here on. Resolves once the CLI has subscribed this process. */
  async subscribe(): Promise<void> {
    const response = await fetch(`${this.url}/event`, {
      headers: this.headers,
      signal: this.#stream.signal,
    });
    if (!response.ok || !response.body)
      throw new Error(`OpenCode refused its event stream (${response.status}).`);
    const connected = Promise.withResolvers<void>();
    const read = async (body: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of body) {
        buffer += decoder.decode(chunk, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop()!;
        for (const block of blocks) {
          const data = block
            .split("\n")
            .flatMap((line) => (line.startsWith("data:") ? [line.slice(5)] : []))
            .join("\n");
          if (!data) continue;
          const event = JSON.parse(data) as OpenCodeEvent;
          if (event.type === "server.connected") connected.resolve();
          this.receive(event);
        }
      }
    };
    void read(response.body)
      .then(
        () => new Error("OpenCode closed its event stream."),
        (error: Error) => error,
      )
      .then(async (error) => {
        connected.reject(error);
        // Without events a turn would never end.
        await this.close(error);
      })
      .catch(console.error);
    await connected.promise;
  }

  receive(event: OpenCodeEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  onEvent(listener: (event: OpenCodeEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onClose(listener: (error: Error) => void): () => void {
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  /** Keep a retiring process until the returned release is called. */
  hold(): () => void {
    this.#holds++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (--this.#holds === 0 && this.#retiring) void this.close();
    };
  }

  async closeWhenIdle(): Promise<void> {
    this.#retiring = true;
    if (this.#holds === 0) await this.close();
    await this.#closed.promise;
  }

  async close(error = new Error("OpenCode stopped.")): Promise<void> {
    if (this.#failure) return this.#closed.promise;
    this.#failure = error;
    this.#stream.abort();
    for (const listener of this.#closeListeners) listener(error);
    await this.terminate();
    liveClients.delete(this);
    this.#closed.resolve();
  }
}

/** Use a process of its own, which sees the CLI's current credentials, models, and skills. */
export async function withFreshClient<T>(
  options: OpenCodeClientOptions,
  use: (client: OpenCodeClient) => Promise<T>,
): Promise<T> {
  const client = await OpenCodeClient.start(options);
  try {
    return await use(client);
  } finally {
    await client.close();
  }
}

/** Use the process all history reads share, started at the first. */
export async function withReader<T>(use: (client: OpenCodeClient) => Promise<T>): Promise<T> {
  const started = (reader.client ??= OpenCodeClient.start());
  const forget = () => {
    if (reader.client === started) reader.client = undefined;
  };
  let client: OpenCodeClient;
  try {
    client = await started;
  } catch (error) {
    forget();
    throw error;
  }
  if (!client.usable) {
    forget();
    return withReader(use);
  }
  const release = client.hold();
  try {
    return await use(client);
  } finally {
    release();
  }
}

/** Close each process on another version once nothing runs on it. */
export async function replaceOutdatedClients(version: string): Promise<boolean> {
  const outdated = [...liveClients].filter((client) => client.version !== version);
  await Promise.all(outdated.map((client) => client.closeWhenIdle()));
  return outdated.length > 0;
}

export async function stopClients(): Promise<void> {
  reader.client = undefined;
  await Promise.all([...liveClients].map((client) => client.close()));
}

function errorMessage(body: string): string | undefined {
  try {
    const { data, message } = JSON.parse(body) as { data?: { message?: string }; message?: string };
    return data?.message ?? message;
  } catch {
    return undefined;
  }
}
