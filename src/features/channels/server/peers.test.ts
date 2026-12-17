import { expect, test } from "bun:test";
import { createPeerChannel, listPeerChannels } from "./peers";
import { servePeer, setPeers, toyBoxServer } from "@workspace/server/testFixtures";
import { channelCatalog } from "./testFixtures";

test("lists every answering peer server's channels under its name", async () => {
  const studio = servePeer(
    toyBoxServer(
      "Studio",
      channelCatalog([
        { id: "apple", name: "Apple", purpose: "Ship the apps." },
        { id: "web", name: "Web", purpose: null },
      ]),
    ),
  );
  // A peer that lists its channels but doesn't name itself isn't a Toy Box server.
  const nameless = servePeer((request) =>
    new URL(request.url).pathname === "/api/v1/channels"
      ? Response.json({ channels: [{ id: "old", name: "Old" }] })
      : new Response("Not found", { status: 404 }),
  );
  setPeers(studio.href, nameless.href, "http://127.0.0.1:1");

  expect(await listPeerChannels()).toEqual([
    { channelId: "apple", name: "Apple", purpose: "Ship the apps.", server: "Studio" },
    { channelId: "web", name: "Web", server: "Studio" },
  ]);
});

test("creates a channel on the peer server with the given name", async () => {
  const created: unknown[] = [];
  const studio = servePeer(
    toyBoxServer("Studio", async (request) => {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/api/v1/channels")
        return new Response("Not found", { status: 404 });
      created.push(await request.json());
      return Response.json({ id: "apple", name: "Apple", purpose: "Ship the apps." });
    }),
  );
  setPeers(studio.href);
  const input = {
    name: "Apple",
    purpose: "Ship the apps.",
    model: { provider: "copilot", name: "gpt-5.5" },
  };

  expect(await createPeerChannel("Studio", input)).toEqual({
    channelId: "apple",
    name: "Apple",
    purpose: "Ship the apps.",
    server: "Studio",
  });
  expect(created).toEqual([input]);
  await expect(createPeerChannel("Garage", input)).rejects.toThrow();
});
