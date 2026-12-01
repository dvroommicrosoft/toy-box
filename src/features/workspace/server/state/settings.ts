import { DEFAULT_SETTINGS, normalizeSettings } from "@workspace/model/config/settings";
import type { Settings } from "@workspace/model/config/settings";
import { getStateDatabase } from "@/server/database";

// Settings are one document in a singleton row. The column only accepts valid JSON and
// normalization falls back per key, so a stored row always reads.
const SETTINGS_ROW_ID = 1;

export async function getSettings(): Promise<Settings> {
  const db = await getStateDatabase();
  const [row] = await db<{ value: string }[]>`
    SELECT value FROM settings WHERE id = ${SETTINGS_ROW_ID}
  `;
  return row ? normalizeSettings(JSON.parse(row.value)) : DEFAULT_SETTINGS;
}

export async function saveSettings(settings: Settings): Promise<void> {
  const db = await getStateDatabase();
  await db`
    INSERT INTO settings (id, value)
    VALUES (${SETTINGS_ROW_ID}, ${JSON.stringify(settings)})
    ON CONFLICT(id) DO UPDATE SET value = excluded.value
  `;
}
