import { generateSecurityKey } from './crypto';
import type { AppConfig, ProviderConfig } from './types';

export const CONFIG_KEY = 'gtrans:config';
export const API_KEY_MASK = '********';

const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

function isMissingTableError(err: unknown): boolean {
  return err instanceof Error && /no such table/i.test(err.message);
}

async function ensureSchema(db: D1Database): Promise<void> {
  await db.prepare(CREATE_TABLE_SQL).run();
}

async function writeConfigRow(db: D1Database, config: AppConfig): Promise<void> {
  await db
    .prepare(
      'INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    )
    .bind(CONFIG_KEY, JSON.stringify(config), config.updatedAt)
    .run();
}

export const DEFAULT_SYSTEM_PROMPTS = `You are a professional translation processor. Strictly follow:
1. Maintain strict ID-text correspondence
2. Detect and correct OCR errors (e.g., character confusion, missing symbols)
3. Apply vocabulary replacements during translation
4. Preserve JSON structure with proper escaping
5. Output only required translations`;

export const DEFAULT_USER_PROMPTS = `Translate JSON entries to {{targetLang}}:

Input Format:
[{"id":1,"text":"Source Text"}]

Output Format:
{"translations":[{"id":1,"text":"Translated Text"}]}

Vocabulary (case-{{glossarySensitive}}):
{{glossaryList}}

Instructions:
1. Processing sequence:
   - Phase 1: Fix OCR errors (e.g., 1↔l, 0↔O, missing punctuation)
   - Phase 2: Translate text while applying vocabulary replacements
   - Phase 3: Ensure JSON-safe escaping for all outputs
2. Preserve numerical values and technical codes unchanged
3. Never add explanations or non-requested content


BEGIN INPUT:
{{original}}`;

export function createDefaultConfig(): AppConfig {
  return {
    securityKey: generateSecurityKey(),
    agentVersionName: '1.0',
    agentVersionNumber: 1,
    providers: [],
    engines: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function loadConfig(db: D1Database): Promise<AppConfig> {
  let row: { value: string } | null;
  try {
    row = await db
      .prepare('SELECT value FROM app_config WHERE key = ?')
      .bind(CONFIG_KEY)
      .first<{ value: string }>();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    await ensureSchema(db);
    row = null;
  }

  if (!row || typeof row.value !== 'string') {
    const initial = createDefaultConfig();
    await writeConfigRow(db, initial);
    return initial;
  }

  let parsed: Partial<AppConfig>;
  try {
    const raw = JSON.parse(row.value);
    parsed = raw && typeof raw === 'object' ? (raw as Partial<AppConfig>) : {};
  } catch {
    const initial = createDefaultConfig();
    await writeConfigRow(db, initial);
    return initial;
  }

  return {
    securityKey:
      typeof parsed.securityKey === 'string' && new TextEncoder().encode(parsed.securityKey).byteLength === 16
        ? parsed.securityKey
        : generateSecurityKey(),
    agentVersionName: parsed.agentVersionName || '1.0',
    agentVersionNumber: typeof parsed.agentVersionNumber === 'number' ? parsed.agentVersionNumber : 1,
    providers: Array.isArray(parsed.providers) ? parsed.providers : [],
    engines: Array.isArray(parsed.engines) ? parsed.engines : [],
    updatedAt: parsed.updatedAt || new Date().toISOString(),
  };
}

export async function saveConfig(db: D1Database, config: AppConfig): Promise<AppConfig> {
  const keyBytes = new TextEncoder().encode(config.securityKey);
  if (keyBytes.byteLength !== 16) {
    throw new Error('securityKey 必须正好为 16 字节（16 位 ASCII 字符）以兼容 AES-128-CBC');
  }
  const next: AppConfig = {
    ...config,
    updatedAt: new Date().toISOString(),
  };
  try {
    await writeConfigRow(db, next);
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    await ensureSchema(db);
    await writeConfigRow(db, next);
  }
  return next;
}

export function maskConfigForClient(config: AppConfig): AppConfig {
  return {
    ...config,
    providers: config.providers.map((p) => ({
      ...p,
      apiKey: p.apiKey ? API_KEY_MASK : '',
    })),
  };
}

/**
 * Merge incoming provider list while preserving existing API keys when masked or empty.
 */
export function mergeProviders(
  existing: ProviderConfig[],
  incoming: ProviderConfig[]
): ProviderConfig[] {
  const existingMap = new Map(existing.map((p) => [p.id, p]));
  return incoming.map((p) => {
    const prev = existingMap.get(p.id);
    const shouldKeepKey = prev && (p.apiKey === API_KEY_MASK || p.apiKey === '');
    return {
      ...p,
      apiKey: shouldKeepKey ? prev.apiKey : p.apiKey.trim(),
      url: p.url.trim(),
      name: p.name.trim(),
      id: p.id.trim(),
    };
  });
}
