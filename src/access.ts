import type { AccessIdentity, Env } from './types';

interface Jwk {
  kty: string;
  kid?: string;
  use?: string;
  alg?: string;
  n: string;
  e: string;
}

interface JwksResponse {
  keys: Jwk[];
}

interface CachedJwks {
  teamDomain: string;
  expiresAt: number;
  keys: Jwk[];
}

const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
let jwksCache: CachedJwks | null = null;

const textDecoder = new TextDecoder();

function normalizeTeamDomain(domain: string): string {
  return domain.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function base64UrlToUint8Array(input: string): Uint8Array {
  let b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function extractAccessToken(request: Request): string | null {
  const headerToken = request.headers.get('Cf-Access-Jwt-Assertion');
  if (headerToken?.trim()) return headerToken.trim();

  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === 'CF_Authorization') {
      const value = rest.join('=').trim();
      if (value) return value;
    }
  }
  return null;
}

async function fetchJwks(teamDomain: string): Promise<Jwk[]> {
  const now = Date.now();
  if (jwksCache && jwksCache.teamDomain === teamDomain && jwksCache.expiresAt > now) {
    return jwksCache.keys;
  }
  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudflare Access JWKS: HTTP ${res.status}`);
  }
  const body = (await res.json()) as JwksResponse;
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error('Cloudflare Access JWKS response contains no keys');
  }
  jwksCache = {
    teamDomain,
    expiresAt: now + JWKS_CACHE_TTL_MS,
    keys: body.keys,
  };
  return body.keys;
}

export async function verifyZeroTrustRequest(
  request: Request,
  env: Env
): Promise<{ ok: true; identity: AccessIdentity } | { ok: false; status: number; error: string }> {
  // Explicit local-development bypass (never enable in production)
  if (env.DEV_BYPASS_ACCESS === 'true') {
    return {
      ok: true,
      identity: {
        email: 'dev-bypass@local',
        sub: 'dev-local',
        bypass: true,
      },
    };
  }

  const rawTeam = env.CF_ACCESS_TEAM_DOMAIN || '';
  const aud = (env.CF_ACCESS_AUD || '').trim();
  const teamDomain = normalizeTeamDomain(rawTeam);

  if (
    !teamDomain ||
    teamDomain.includes('REPLACE_WITH_YOUR') ||
    !aud ||
    aud.includes('REPLACE_WITH_YOUR')
  ) {
    return {
      ok: false,
      status: 503,
      error: 'Cloudflare Zero Trust (CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD) is not configured.',
    };
  }

  const token = extractAccessToken(request);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Missing Cloudflare Access JWT (Cf-Access-Jwt-Assertion header or CF_Authorization cookie).',
    };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: 'Malformed Cloudflare Access JWT.' };
  }

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string | string[];
    exp?: number;
    nbf?: number;
    email?: string;
    sub?: string;
  };
  try {
    header = JSON.parse(textDecoder.decode(base64UrlToUint8Array(parts[0])));
    payload = JSON.parse(textDecoder.decode(base64UrlToUint8Array(parts[1])));
  } catch {
    return { ok: false, status: 401, error: 'Invalid Cloudflare Access JWT encoding.' };
  }

  if (header.alg !== 'RS256') {
    return { ok: false, status: 401, error: `Unsupported JWT algorithm: ${header.alg ?? 'none'}` };
  }

  const expectedIssuer = `https://${teamDomain}`;
  if (payload.iss !== expectedIssuer) {
    return { ok: false, status: 401, error: 'Invalid JWT issuer.' };
  }

  const audList = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!audList.includes(aud)) {
    return { ok: false, status: 401, error: 'Invalid JWT audience.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    return { ok: false, status: 401, error: 'Cloudflare Access JWT has expired.' };
  }
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) {
    return { ok: false, status: 401, error: 'Cloudflare Access JWT is not yet valid.' };
  }

  let keys: Jwk[];
  try {
    keys = await fetchJwks(teamDomain);
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: err instanceof Error ? err.message : 'Unable to fetch Access public keys.',
    };
  }

  const candidates = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
  if (candidates.length === 0) {
    // Clear cache once in case keys rotated
    jwksCache = null;
    return { ok: false, status: 401, error: 'Signing key not found in Cloudflare Access JWKS.' };
  }

  const signedData = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = base64UrlToUint8Array(parts[2]);

  for (const jwk of candidates) {
    if (jwk.kty !== 'RSA') continue;
    try {
      const cryptoKey = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
      const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signature, signedData);
      if (valid) {
        return {
          ok: true,
          identity: {
            email: payload.email || payload.sub || 'authenticated',
            sub: payload.sub || '',
            bypass: false,
          },
        };
      }
    } catch {
      // try next candidate key
    }
  }

  return { ok: false, status: 401, error: 'Invalid Cloudflare Access JWT signature.' };
}
