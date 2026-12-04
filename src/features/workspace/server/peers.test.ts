import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, onTestFinished, test } from "bun:test";
import { getPeerServers, listTailnetAddresses } from "./peers";
import { servePeer, setPeers, toyBoxServer } from "./testFixtures";

test("lists only the peers that answer as Toy Box servers, with their names and releases", async () => {
  const studio = servePeer(toyBoxServer("Studio"));
  const other = servePeer(() => new Response("Not found", { status: 404 }));
  setPeers(studio.href, other.href, "http://127.0.0.1:1");

  expect(await getPeerServers()).toEqual([
    { origin: studio.origin, name: "Studio", version: "0.4.0", installedVersion: null },
  ]);
});

test("this machine's tailnet addresses are the IPs the Tailscale CLI prints", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tailscale-"));
  await Bun.write(
    join(dir, "tailscale"),
    `#!/bin/sh\n[ "$TAILSCALE_BE_CLI" = 1 ] && [ "$1" = ip ] && printf '100.101.102.103\\nfd7a:115c:a1e0::1\\n'\n`,
  );
  await chmod(join(dir, "tailscale"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  onTestFinished(async () => {
    process.env.PATH = path;
    await rm(dir, { recursive: true });
  });

  expect(await listTailnetAddresses()).toEqual(["100.101.102.103", "fd7a:115c:a1e0::1"]);
});
