import { getProcessValue } from "@/shared/server/processState";
import { shutdown } from "@/shared/server/shutdown";
import { userEnvironment } from "@/shared/server/userEnvironment";
import { TerminalServer, type TerminalServerOptions } from "thrush/core";

type HostedTerminal = Parameters<TerminalServerOptions["pty"]>[0];

/**
 * The server's shells, each named by the ID its client chooses. A shell no socket shows lives until
 * it has written nothing for 5 minutes, Thrush's default, so returning to the tab resumes it.
 */
export const terminalHost = getProcessValue("terminal-host", () => {
  const server = new TerminalServer((terminal) => spawnShell(terminal));
  // Live shells would keep the server running, so they end as it shuts down. A disposed server
  // takes no new shells, so a Vite restart in development, which reruns startups, leaves it be.
  shutdown.signal.addEventListener("abort", () => void server.dispose(), { once: true });
  return server;
});

/** Starts the terminal's shell in a PTY, or shows why it couldn't start. */
export function spawnShell(terminal: HostedTerminal) {
  try {
    // Thrush's environment names the terminal type and hooks the shell up to report its commands.
    const pty = Bun.spawn([terminal.shell], {
      env: { ...userEnvironment(), ...terminal.environment },
      terminal: {
        cols: terminal.columns,
        rows: terminal.rows,
        data: (_, bytes) => terminal.write(bytes),
      },
    });
    void pty.exited
      .catch((error) => console.error("[terminal] Shell exited with error:", error))
      .then(() => terminal.close());

    // Closing Bun's PTY hangs up the shell.
    return pty.terminal!;
  } catch (error) {
    console.error("[terminal] Unable to start shell:", error);
    const message = error instanceof Error ? error.message : String(error);
    terminal.write(
      new TextEncoder().encode(`\x1b[31mUnable to start ${terminal.shell}: ${message}\x1b[0m\r\n`),
    );
    // A shell that ended would close the pane before its user reads why, so the reason stays on
    // screen until Close, and reopening the pane tries again.
    return { write() {}, resize() {}, close() {} };
  }
}
