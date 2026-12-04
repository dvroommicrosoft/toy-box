import type { AddressInfo } from "node:net";
import { expect, onTestFinished, test } from "bun:test";
import { forward } from "./tailnetListener";

test("a forwarder carries requests and socket upgrades to the server behind it", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, server) =>
      server.upgrade(request) ? undefined : new Response(new URL(request.url).host),
    websocket: {
      message(socket, message) {
        socket.send(`echo ${String(message)}`);
      },
    },
  });
  const forwarder = await forward(
    { host: "127.0.0.1", port: 0 },
    { host: "127.0.0.1", port: server.port! },
  );
  onTestFinished(() => {
    forwarder.close();
    void server.stop(true);
  });
  const front = `127.0.0.1:${(forwarder.address() as AddressInfo).port}`;

  expect(await (await fetch(`http://${front}/`)).text()).toBe(front);

  const socket = new WebSocket(`ws://${front}/socket`);
  socket.onopen = () => socket.send("hi");
  const reply = await new Promise((resolve) => (socket.onmessage = (event) => resolve(event.data)));
  socket.close();
  expect(reply).toBe("echo hi");
});
