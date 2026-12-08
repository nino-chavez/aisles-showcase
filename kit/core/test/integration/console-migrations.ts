import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

const MIGRATIONS_DIR = process.env.AISLES_CONSOLE_MIGRATIONS_DIR ?? 'kit/console/supabase/migrations';

/**
 * Every console migration, in file-name order, as the console's own harness applies them. Hand-kept lists here
 * drifted each time a migration was added (a new column missing from a scratch database broke the store test,
 * 2026-09-30), so the scratch databases take the directory as it is.
 */
export async function consoleMigrationPaths(): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((file) => file.endsWith('.sql')).sort();
  if (files.length === 0) throw new Error(`no console migrations found in ${MIGRATIONS_DIR}`);
  return files.map((file) => join(MIGRATIONS_DIR, file));
}
