// Saved drafts, one per composer, kept for a day after their last edit. Reads are process-local;
// edits are written through to the state database, which restores them after a restart.

import type { DraftKey, SavedDraft, SavedDrafts } from "@workspace/model/state/drafts";
import { getStateDatabase } from "@/server/database";
import { sharedMap } from "@/shared/server/processState";

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const drafts = sharedMap<SavedDraft>("workspace-drafts");

export function getSavedDrafts(now: number = Date.now()): SavedDrafts {
  const result: SavedDrafts = {};
  for (const [key, draft] of drafts) {
    if (now - draft.updatedAt >= DRAFT_TTL_MS) drafts.delete(key);
    else result[key as DraftKey] = draft;
  }
  return result;
}

/** Stamps a client's edit with server time; null when it changes nothing. */
export function saveDraft(
  key: DraftKey,
  text: string,
  origin: string,
  now: number = Date.now(),
): SavedDraft | null {
  const current = drafts.get(key);
  if (current?.text === text && current.origin === origin) return null;
  const draft = { text, origin, updatedAt: now };
  drafts.set(key, draft);
  return draft;
}

export function deleteSavedDraft(key: DraftKey): void {
  drafts.delete(key);
}

/** Writes a composer's draft, or its absence, to the state database. */
export async function persistDraft(key: DraftKey): Promise<void> {
  const db = await getStateDatabase();
  const draft = drafts.get(key);
  if (draft) {
    await db`
      INSERT INTO drafts (key, text, origin, updated_at)
      VALUES (${key}, ${draft.text}, ${draft.origin}, ${draft.updatedAt})
      ON CONFLICT(key) DO UPDATE SET
        text = excluded.text, origin = excluded.origin, updated_at = excluded.updated_at
    `;
  } else {
    await db`DELETE FROM drafts WHERE key = ${key}`;
  }
}

/** Loads the drafts saved before this process started, dropping expired ones. */
export async function restoreSavedDrafts(now: number = Date.now()): Promise<void> {
  const db = await getStateDatabase();
  await db`DELETE FROM drafts WHERE updated_at <= ${now - DRAFT_TTL_MS}`;
  const rows = await db<{ key: string; text: string; origin: string; updated_at: number }[]>`
    SELECT key, text, origin, updated_at FROM drafts
  `;
  for (const row of rows) {
    const current = drafts.get(row.key);
    if (!current || current.updatedAt < row.updated_at) {
      drafts.set(row.key, {
        text: row.text,
        origin: row.origin,
        updatedAt: Number(row.updated_at),
      });
    }
  }
}
