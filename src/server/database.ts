// Shared application database.
//
// Opens a single SQLite connection at ~/.toy-box/toy-box.sqlite and migrates it
// on startup, so every reader can await it. Each feature's `server/schema.ts`
// default-exports its schema: an ordered list of versions that builds its
// tables. The `feature_schemas` table records which version of each feature's
// schema is installed, by folder name, and `feature_schema_versions` records a
// checksum of each version it ran.
// This module owns the connection, its pragmas, and discovering those schemas.
//
// To change a feature's tables, append a version to its schema. Never edit or
// reorder one that has run, even on your own database: migration refuses to
// start when a version's SQL differs from the one recorded. Versions run with foreign keys enforced, so
// rebuilding a referenced table in one would cascade into its rows.

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { byFeature } from "@/shared/features";
import { sharedMap } from "@/shared/server/processState";

const featureSchemas = byFeature(
  import.meta.glob<readonly string[]>("../features/*/server/schema.ts", {
    eager: true,
    import: "default",
  }),
);

const databases = sharedMap<Promise<Bun.SQL>>("state-databases");

export function getStateDatabase(): Promise<Bun.SQL> {
  let database = databases.get("default");
  if (!database) {
    const path = join(homedir(), ".toy-box", "toy-box.sqlite");
    database = (async () => {
      const db = createRuntimeDatabase(path);
      await initializeSchema(db, path);
      return db;
    })();
    databases.set("default", database);
  }
  return database;
}

/** Serve a connection as the state database, as tests do with their own. */
export function setStateDatabase(db: Bun.SQL): void {
  databases.set("default", Promise.resolve(db));
}

/** Run an operation atomically. Bun queues overlapping transactions on the
 * shared connection, but any query issued while one is open joins it. Await
 * only database calls inside, so unrelated work never lands in a transaction. */
export function inStateTransaction<Result>(
  db: Bun.SQL,
  operation: (transaction: Bun.SQL) => Promise<Result>,
): Promise<Result> {
  return db.begin("IMMEDIATE", operation);
}

/** Install each feature schema's versions that this database hasn't run yet,
 * one feature per transaction, and record the version it reached. The record
 * never moves backwards, so an older Toy Box can't make a newer one rerun its
 * versions. A version whose SQL changed after it ran fails migration, since
 * its change would otherwise never reach this database. */
export async function migrate(
  db: Bun.SQL,
  featureSchemas: Record<string, readonly string[]>,
): Promise<void> {
  await db`
    CREATE TABLE IF NOT EXISTS feature_schemas (
      name    TEXT PRIMARY KEY,
      version INTEGER NOT NULL
    )
  `;
  await db`
    CREATE TABLE IF NOT EXISTS feature_schema_versions (
      name     TEXT NOT NULL,
      version  INTEGER NOT NULL,
      checksum TEXT NOT NULL,
      PRIMARY KEY (name, version)
    )
  `;

  for (const [name, versions] of Object.entries(featureSchemas)) {
    await inStateTransaction(db, async (transaction) => {
      const [recorded] = await transaction<{ version: number }[]>`
        SELECT version FROM feature_schemas WHERE name = ${name}
      `;
      const applied = recorded?.version ?? 0;
      const checksums = versions.map(checksum);
      const ran = await transaction<{ version: number; checksum: string }[]>`
        SELECT version, checksum FROM feature_schema_versions WHERE name = ${name}
      `;
      for (const { version, checksum } of ran) {
        if (version <= versions.length && checksums[version - 1] !== checksum) {
          throw new Error(
            `The ${name} schema's version ${version} changed after it ran on this database. ` +
              `Restore it and append a new version with the change.`,
          );
        }
      }

      for (const version of versions.slice(applied)) {
        await transaction.unsafe(version);
      }
      // Versions that ran before checksums were recorded are trusted as they are now.
      const recordedVersions = new Set(ran.map(({ version }) => version));
      for (const [index, sum] of checksums.entries()) {
        if (recordedVersions.has(index + 1)) continue;
        await transaction`
          INSERT INTO feature_schema_versions (name, version, checksum)
          VALUES (${name}, ${index + 1}, ${sum})
        `;
      }
      await transaction`
        INSERT INTO feature_schemas (name, version) VALUES (${name}, ${versions.length})
        ON CONFLICT (name) DO UPDATE SET version = excluded.version
        WHERE excluded.version > version
      `;
    });
  }
}

/** Identifies a version's SQL, ignoring whitespace so reindenting it isn't a change. */
function checksum(version: string): string {
  const sql = version.trim().replace(/\s+/g, " ");
  return new Bun.CryptoHasher("sha256").update(sql).digest("hex");
}

function createRuntimeDatabase(path: string): Bun.SQL {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  return new Bun.SQL({ adapter: "sqlite", filename: path, strict: true });
}

async function initializeSchema(db: Bun.SQL, path: string): Promise<void> {
  await db`PRAGMA foreign_keys = ON`;
  if (path !== ":memory:") {
    await db`PRAGMA journal_mode = WAL`;
    await db`PRAGMA synchronous = NORMAL`;
  }

  await migrate(db, featureSchemas);
}

/** Create a standalone database connection for tests that need isolated state. */
export async function createTestDatabase(path = ":memory:"): Promise<Bun.SQL> {
  const db = createRuntimeDatabase(path);
  await initializeSchema(db, path);
  return db;
}
