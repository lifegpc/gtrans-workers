import { langCodeToName, langNameUppercase } from './langCodes';
import { DEFAULT_SYSTEM_PROMPTS, DEFAULT_USER_PROMPTS } from './storage';
import type { EngineConfig, ProviderConfig } from './types';

export interface GlossaryEntry {
  srcWords: string;
  targetWords: string;
}

export interface TranslateBatchParams {
  provider: ProviderConfig;
  engine: EngineConfig;
  sourceLang: string;
  targetLang: string;
  inputs: string[];
  glossaryWords: GlossaryEntry[];
  glossaryIgnoreCase: boolean;
  previousTranslationInputs: string[];
  customPrompt: string;
}

export function textsToJson(texts: string[]): string {
  return JSON.stringify(texts.map((text, index) => ({ id: index + 1, text })));
}

/**
 * Parse LLM JSON response into a list of translated strings aligned with `inputs`.
 * Handles markdown code fences, top-level arrays, trailing commas, and missing keys.
 */
export function parseTranslationJson(rawContent: string, inputs: string[]): string[] {
  let content = rawContent.trim();

  // Strip optional markdown code fences (```json ... ```)
  const fenceMatch = content.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    content = fenceMatch[1].trim();
  }

  // Wrap top-level array into {"translations": [...]}
  if (content.startsWith('[')) {
    content = `{"translations":${content}}`;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    // Light repair: strip trailing commas before } or ] and extract first JSON object
    const objStart = content.indexOf('{');
    const objEnd = content.lastIndexOf('}');
    const candidate = (objStart !== -1 && objEnd > objStart ? content.slice(objStart, objEnd + 1) : content)
      .replace(/,\s*([}\]])/g, '$1');
    parsed = JSON.parse(candidate);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('LLM returned non-object JSON payload');
  }

  const root = parsed as Record<string, unknown>;
  const keys = Object.keys(root);
  if (keys.length === 0) {
    return inputs.map(() => '');
  }

  const listCandidate = Array.isArray(root.translations) ? root.translations : root[keys[0]];
  if (!Array.isArray(listCandidate)) {
    throw new Error('LLM JSON response missing translations array');
  }

  const byId = new Map<number, string>();
  for (const item of listCandidate) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawId = rec.id;
    const id = typeof rawId === 'number' ? rawId : Number.parseInt(String(rawId), 10);
    if (Number.isFinite(id) && typeof rec.text === 'string') {
      byId.set(id, rec.text);
    }
  }

  return inputs.map((original, index) => {
    const key = index + 1;
    return byId.has(key) ? (byId.get(key) as string) : original;
  });
}

function formatGlossaryJson(glossaryWords: GlossaryEntry[]): string {
  if (!glossaryWords.length) return '';
  const map: Record<string, string> = {};
  for (const entry of glossaryWords) {
    if (entry.srcWords) {
      map[entry.srcWords] = entry.targetWords;
    }
  }
  return Object.keys(map).length > 0 ? JSON.stringify(map) : '';
}

function replacePlaceholders(
  template: string,
  vars: {
    targetLang: string;
    srcLang: string;
    glossarySensitive: string;
    glossaryList?: string;
    original?: string;
  }
): string {
  let out = template
    .replaceAll('{{targetLang}}', vars.targetLang)
    .replaceAll('{{srcLang}}', vars.srcLang)
    .replaceAll('{{glossarySensitive}}', vars.glossarySensitive);
  if (vars.glossaryList !== undefined) {
    out = out.replaceAll('{{glossaryList}}', vars.glossaryList);
  }
  if (vars.original !== undefined) {
    out = out.replaceAll('{{original}}', vars.original);
  }
  return out;
}

export async function translateBatchWithLLM(params: TranslateBatchParams): Promise<string[]> {
  const {
    provider,
    engine,
    sourceLang,
    targetLang,
    inputs,
    glossaryWords,
    glossaryIgnoreCase,
    previousTranslationInputs,
    customPrompt,
  } = params;

  if (inputs.length === 0) return [];

  const srcLangName = langNameUppercase(langCodeToName(sourceLang || 'auto'));
  const targetLangName = langNameUppercase(langCodeToName(targetLang));
  const glossarySensitive = glossaryIgnoreCase ? 'insensitive' : 'sensitive';

  const systemTemplate = (engine.systemPrompts || provider.systemPrompts || DEFAULT_SYSTEM_PROMPTS).trim();
  const userTemplate = (engine.userPrompts || provider.userPrompts || DEFAULT_USER_PROMPTS).trim();

  let systemContent = replacePlaceholders(systemTemplate, {
    targetLang: targetLangName,
    srcLang: srcLangName,
    glossarySensitive,
  }).trim();

  if (customPrompt.trim()) {
    systemContent += `\n${customPrompt.trim()}`;
  }

  if (previousTranslationInputs.length > 0) {
    systemContent += `\nPrevious translations for context (DO NOT translate, for reference only):\n${previousTranslationInputs.join('\n')}`;
  }

  const userContent = replacePlaceholders(userTemplate, {
    targetLang: targetLangName,
    srcLang: srcLangName,
    glossarySensitive,
    glossaryList: formatGlossaryJson(glossaryWords),
    original: textsToJson(inputs),
  });

  const payload: Record<string, unknown> = {
    model: engine.model,
    messages: [
      { role: 'system', content: systemContent },
      { role: 'user', content: userContent },
    ],
  };

  if (provider.responseFormat !== 'none') {
    payload.response_format = { type: 'json_object' };
  }

  const enableThinking =
    engine.enableThinking !== undefined ? engine.enableThinking : provider.enableThinking;
  if (enableThinking === false) {
    payload.reasoning_effort = 'minimal';
  }

  if (typeof provider.temperature === 'number' && Number.isFinite(provider.temperature)) {
    payload.temperature = provider.temperature;
  }

  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    ...(provider.headers || {}),
  };
  if (provider.apiKey) {
    headers.authorization = `Bearer ${provider.apiKey}`;
  }

  const res = await fetch(provider.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`LLM upstream returned HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };

  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('LLM upstream returned empty choices[0].message.content');
  }

  return parseTranslationJson(content, inputs);
}
