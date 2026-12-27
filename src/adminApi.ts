import { generateSecurityKey } from './crypto';
import { translateBatchWithLLM } from './llm';
import {
  DEFAULT_SYSTEM_PROMPTS,
  DEFAULT_USER_PROMPTS,
  loadConfig,
  maskConfigForClient,
  mergeProviders,
  saveConfig,
} from './storage';
import type { AccessIdentity, AppConfig, EngineConfig, Env, ProviderConfig } from './types';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export async function handleAdminApi(
  request: Request,
  env: Env,
  pathname: string,
  identity: AccessIdentity
): Promise<Response> {
  const method = request.method.toUpperCase();

  // GET /admin/api/me
  if (pathname === '/admin/api/me' && method === 'GET') {
    return jsonResponse({ identity });
  }

  // GET /admin/api/config
  if (pathname === '/admin/api/config' && method === 'GET') {
    const config = await loadConfig(env.CONFIG_KV);
    return jsonResponse({
      config: maskConfigForClient(config),
      defaults: {
        systemPrompts: DEFAULT_SYSTEM_PROMPTS,
        userPrompts: DEFAULT_USER_PROMPTS,
      },
      identity,
    });
  }

  // PUT /admin/api/config
  if (pathname === '/admin/api/config' && method === 'PUT') {
    let body: Partial<AppConfig>;
    try {
      body = (await request.json()) as Partial<AppConfig>;
    } catch {
      return jsonResponse({ error: '无效的 JSON 请求体' }, 400);
    }

    const existing = await loadConfig(env.CONFIG_KV);
    const securityKey = typeof body.securityKey === 'string' ? body.securityKey.trim() : existing.securityKey;

    if (new TextEncoder().encode(securityKey).byteLength !== 16) {
      return jsonResponse({ error: 'Security Key 必须正好为 16 位 ASCII 字符（16 字节）' }, 400);
    }

    const providers: ProviderConfig[] = Array.isArray(body.providers)
      ? mergeProviders(existing.providers, body.providers)
      : existing.providers;

    // Basic validation
    for (const p of providers) {
      if (!p.id || !p.name || !p.url) {
        return jsonResponse({ error: '每个服务商必须填写 id、名称和 API URL' }, 400);
      }
      try {
        new URL(p.url);
      } catch {
        return jsonResponse({ error: `服务商 "${p.name}" 的 URL 无效: ${p.url}` }, 400);
      }
    }

    const engines: EngineConfig[] = Array.isArray(body.engines)
      ? body.engines.map((e) => ({
          ...e,
          code: (e.code || '').trim(),
          name: (e.name || '').trim(),
          providerId: (e.providerId || '').trim(),
          model: (e.model || '').trim(),
          enabled: Boolean(e.enabled),
        }))
      : existing.engines;

    const providerIds = new Set(providers.map((p) => p.id));
    for (const e of engines) {
      if (!e.code || !e.name || !e.model || !e.providerId) {
        return jsonResponse({ error: '每个引擎必须填写 code、名称、模型和服务商' }, 400);
      }
      if (!providerIds.has(e.providerId)) {
        return jsonResponse({ error: `引擎 "${e.name}" 引用了不存在的服务商 ID: ${e.providerId}` }, 400);
      }
    }

    const updated = await saveConfig(env.CONFIG_KV, {
      securityKey,
      agentVersionName: (body.agentVersionName || existing.agentVersionName || '1.0').trim(),
      agentVersionNumber:
        typeof body.agentVersionNumber === 'number' && Number.isFinite(body.agentVersionNumber)
          ? Math.max(1, Math.trunc(body.agentVersionNumber))
          : existing.agentVersionNumber,
      providers,
      engines,
      updatedAt: new Date().toISOString(),
    });

    return jsonResponse({ config: maskConfigForClient(updated) });
  }

  // POST /admin/api/security-key/regenerate
  if (pathname === '/admin/api/security-key/regenerate' && method === 'POST') {
    const existing = await loadConfig(env.CONFIG_KV);
    const updated = await saveConfig(env.CONFIG_KV, {
      ...existing,
      securityKey: generateSecurityKey(),
    });
    return jsonResponse({ securityKey: updated.securityKey, updatedAt: updated.updatedAt });
  }

  // POST /admin/api/test
  if (pathname === '/admin/api/test' && method === 'POST') {
    let body: {
      engineCode?: string;
      sourceLang?: string;
      targetLang?: string;
      text?: string;
      customPrompt?: string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: '无效的 JSON 请求体' }, 400);
    }

    const config = await loadConfig(env.CONFIG_KV);
    const engine = config.engines.find((e) => e.code === body.engineCode);
    if (!engine) {
      return jsonResponse({ error: `未找到引擎: ${body.engineCode}` }, 404);
    }
    const provider = config.providers.find((p) => p.id === engine.providerId);
    if (!provider) {
      return jsonResponse({ error: `未找到引擎对应的服务商: ${engine.providerId}` }, 404);
    }

    const inputText = (body.text || '').trim();
    if (!inputText) {
      return jsonResponse({ error: '请输入要测试翻译的文本' }, 400);
    }

    const start = Date.now();
    try {
      const results = await translateBatchWithLLM({
        provider,
        engine,
        sourceLang: body.sourceLang || 'auto',
        targetLang: body.targetLang || 'zh-CN',
        inputs: [inputText],
        glossaryWords: [],
        glossaryIgnoreCase: true,
        previousTranslationInputs: [],
        customPrompt: body.customPrompt || '',
      });
      return jsonResponse({
        ok: true,
        result: results[0] ?? '',
        latencyMs: Date.now() - start,
      });
    } catch (err) {
      return jsonResponse(
        {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - start,
        },
        502
      );
    }
  }

  return jsonResponse({ error: 'Not Found' }, 404);
}
