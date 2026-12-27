import { verifyZeroTrustRequest } from './access';
import { handleAdminApi } from './adminApi';
import { grpcCorsHeaders } from './grpc';
import {
  handleAgentInfo,
  handleHealthCheck,
  handleTranslate,
  handleUsabilityCheck,
} from './grpcHandlers';
import type { Env } from './types';

const GRPC_PREFIX = '/net.gtransagent.grpc.GTransAgentService/';
const HEALTH_PATH = '/grpc.health.v1.Health/Check';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    // --- 1. gRPC API routes (authenticated via GTransAgent AES-128 securityKey, NOT Zero Trust) ---
    if (pathname.startsWith(GRPC_PREFIX) || pathname === HEALTH_PATH) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: grpcCorsHeaders() });
      }
      if (request.method !== 'POST') {
        return new Response('Method Not Allowed', { status: 405 });
      }

      switch (pathname) {
        case `${GRPC_PREFIX}agentInfo`:
          return handleAgentInfo(request, env);
        case `${GRPC_PREFIX}usabilityCheck`:
          return handleUsabilityCheck(request, env);
        case `${GRPC_PREFIX}translate`:
          return handleTranslate(request, env);
        case HEALTH_PATH:
          return handleHealthCheck(request);
        default:
          return new Response('Unknown gRPC method', { status: 404 });
      }
    }

    // --- 2. Everything else (Frontend UI + Admin API) requires Cloudflare Zero Trust ---
    const auth = await verifyZeroTrustRequest(request, env);
    if (!auth.ok) {
      if (pathname.startsWith('/admin/api/')) {
        return new Response(JSON.stringify({ error: auth.error }), {
          status: auth.status,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }
      return new Response(
        `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>需要 Zero Trust 登录</title></head><body style="font-family:system-ui,sans-serif;max-width:560px;margin:80px auto;padding:24px;line-height:1.6;"><h1>未通过 Zero Trust 鉴权</h1><p>${auth.error}</p><p style="color:#64748b;font-size:14px;">请通过 Cloudflare Access 登录，或在本地开发时于 <code>.dev.vars</code> 中设置 <code>DEV_BYPASS_ACCESS=true</code>。</p></body></html>`,
        {
          status: auth.status,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }
      );
    }

    // Admin JSON APIs
    if (pathname.startsWith('/admin/api/')) {
      return handleAdminApi(request, env, pathname, auth.identity);
    }

    // Static frontend assets (index.html, app.js, styles.css)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Frontend assets binding (ASSETS) not configured.', { status: 500 });
  },
} satisfies ExportedHandler<Env>;
