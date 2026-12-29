import { describe, expect, it } from 'vitest';
import { decryptBytes, decryptText, encryptBytes, encryptText, generateSecurityKey } from '../src/crypto';
import { decodeFirstGrpcFrame, encodeGrpcFrame, encodeTrailerFrame, GrpcStatus } from '../src/grpc';
import { parseTranslationJson } from '../src/llm';
import { loadConfig, saveConfig } from '../src/storage';
import {
  decodeAgentInfoRequest,
  decodeAgentInfoResponse,
  decodeLangItem,
  decodeResultItem,
  decodeTranslateRequest,
  decodeTranslateResponse,
  decodeUsabilityCheckRequest,
  decodeUsabilityCheckResponse,
  encodeAgentInfoRequest,
  encodeAgentInfoResponse,
  encodeLangItem,
  encodeResultItem,
  encodeTranslateRequest,
  encodeTranslateResponse,
  encodeUsabilityCheckRequest,
  encodeUsabilityCheckResponse,
} from '../src/proto';

describe('crypto (AES-128-CBC)', () => {
  it('generates a 16-char alphanumeric security key', () => {
    const key = generateSecurityKey();
    expect(key).toMatch(/^[A-Za-z0-9]{16}$/);
  });

  it('round-trips UTF-8 text encryption and decryption', async () => {
    const key = generateSecurityKey();
    const plaintext = 'Hello GTransAgent 你好世界 1234567890!';
    const ciphertext = await encryptText(plaintext, key);
    const decrypted = await decryptText(ciphertext, key);
    expect(decrypted).toBe(plaintext);
  });

  it('fails decryption with wrong key', async () => {
    const ciphertext = await encryptText('secret', '1234567890abcdef');
    await expect(decryptText(ciphertext, 'fedcba0987654321')).rejects.toThrow();
  });

  it('rejects invalid key length', async () => {
    await expect(encryptText('hello', 'short')).rejects.toThrow(/16 bytes/);
  });
});

describe('protobuf codec', () => {
  it('round-trips AgentInfo request/response', () => {
    const reqBytes = encodeAgentInfoRequest({
      clientVersion: 1000n,
      plaintext: '1766700000000',
      ciphertext: 'abc123==',
    });
    const req = decodeAgentInfoRequest(reqBytes);
    expect(req.clientVersion).toBe(1000n);
    expect(req.plaintext).toBe('1766700000000');
    expect(req.ciphertext).toBe('abc123==');

    const respBytes = encodeAgentInfoResponse({
      agentVersionNumber: 1n,
      agentVersion: '1.0',
      engines: [
        { code: 'gpt-4o-mini', name: 'GPT-4o Mini' },
        { code: 'deepseek-chat', name: 'DeepSeek Chat' },
      ],
      keyVerificationResult: true,
    });
    const resp = decodeAgentInfoResponse(respBytes);
    expect(resp.agentVersion).toBe('1.0');
    expect(resp.keyVerificationResult).toBe(true);
    expect(resp.engines).toHaveLength(2);
    expect(resp.engines[1]).toEqual({ code: 'deepseek-chat', name: 'DeepSeek Chat' });
  });

  it('round-trips UsabilityCheck with 64-bit timestamps', () => {
    const now = 1766720000123n;
    const req = decodeUsabilityCheckRequest(
      encodeUsabilityCheckRequest({ ct: now, engineCode: 'gpt-4o-mini' })
    );
    expect(req.ct).toBe(now);
    expect(req.engineCode).toBe('gpt-4o-mini');

    const resp = decodeUsabilityCheckResponse(
      encodeUsabilityCheckResponse({ ct: now, at: now + 50n, result: true })
    );
    expect(resp.ct).toBe(now);
    expect(resp.at).toBe(now + 50n);
    expect(resp.result).toBe(true);
  });

  it('round-trips encrypted LangItem & ResultItem inside TranslateRequest/Response', async () => {
    const key = '0123456789abcdef';
    const langBytes = encodeLangItem({
      inputLang: 'en',
      inputItemList: [
        {
          id: 42,
          input: 'Test my internet speed',
          glossaryList: [{ srcWords: 'test', targetWords: '检测' }],
          glossaryIgnoreCase: true,
        },
      ],
    });
    const encLang = await encryptBytes(langBytes, key);

    const req = decodeTranslateRequest(
      encodeTranslateRequest({
        requestId: 'req-1',
        targetLang: 'zh-CN',
        engineCode: 'gpt-4o-mini',
        inputDataList: [encLang],
        isAutoTrans: true,
        sourceLang: 'en',
        isSourceLanguageUserSetToAuto: false,
        previousTranslationInputs: [],
        customPrompt: '',
      })
    );
    expect(req.requestId).toBe('req-1');
    const decLang = decodeLangItem(await decryptBytes(req.inputDataList[0], key));
    expect(decLang.inputLang).toBe('en');
    expect(decLang.inputItemList[0].id).toBe(42);
    expect(decLang.inputItemList[0].glossaryList[0]).toEqual({
      srcWords: 'test',
      targetWords: '检测',
    });

    const encResult = await encryptBytes(encodeResultItem({ id: 42, result: '检测我的网速' }), key);
    const resp = decodeTranslateResponse(
      encodeTranslateResponse({
        requestId: 'req-1',
        outputDataList: [encResult],
        isAllItemTransFinished: true,
      })
    );
    expect(resp.isAllItemTransFinished).toBe(true);
    const decResult = decodeResultItem(await decryptBytes(resp.outputDataList[0], key));
    expect(decResult).toEqual({ id: 42, result: '检测我的网速' });
  });
});

describe('gRPC framing', () => {
  it('encodes and decodes data and trailer frames', () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const frame = encodeGrpcFrame(payload);
    expect(frame[0]).toBe(0x00);
    expect(decodeFirstGrpcFrame(frame)).toEqual(payload);

    const trailer = encodeTrailerFrame(GrpcStatus.PERMISSION_DENIED, 'bad key');
    expect(trailer[0]).toBe(0x80);
    const trailerText = new TextDecoder().decode(trailer.subarray(5));
    expect(trailerText).toContain('grpc-status: 7');
    expect(trailerText).toContain('grpc-message: bad%20key');
  });
});

describe('LLM JSON parser', () => {
  it('parses standard json_object response', () => {
    const out = parseTranslationJson(
      '{"translations":[{"id":1,"text":"你好"},{"id":2,"text":"世界"}]}',
      ['Hello', 'World']
    );
    expect(out).toEqual(['你好', '世界']);
  });

  it('handles markdown fences and top-level arrays', () => {
    const out = parseTranslationJson(
      '```json\n[{"id":1,"text":"你好"}]\n```',
      ['Hello']
    );
    expect(out).toEqual(['你好']);
  });

  it('falls back to original text when id is missing', () => {
    const out = parseTranslationJson(
      '{"translations":[{"id":1,"text":"你好"}]}',
      ['Hello', 'World']
    );
    expect(out).toEqual(['你好', 'World']);
  });

  it('repairs trailing commas', () => {
    const out = parseTranslationJson(
      '{"translations":[{"id":1,"text":"你好",},]}',
      ['Hello']
    );
    expect(out).toEqual(['你好']);
  });
});

function createMockD1(options: { startWithoutTable?: boolean } = {}) {
  let hasTable = !options.startWithoutTable;
  const rows = new Map<string, { value: string; updated_at: string }>();
  let createCalls = 0;

  const db = {
    prepare(sql: string) {
      let params: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          params = args;
          return stmt;
        },
        async first<T>() {
          if (sql.includes('SELECT value FROM app_config')) {
            if (!hasTable) {
              throw new Error('D1_ERROR: no such table: app_config');
            }
            const key = String(params[0]);
            const row = rows.get(key);
            return (row ? { value: row.value } : null) as T | null;
          }
          return null;
        },
        async run() {
          if (sql.includes('CREATE TABLE IF NOT EXISTS app_config')) {
            hasTable = true;
            createCalls += 1;
            return { success: true };
          }
          if (sql.includes('INSERT INTO app_config')) {
            if (!hasTable) {
              throw new Error('D1_ERROR: no such table: app_config');
            }
            const [key, value, updatedAt] = params as [string, string, string];
            rows.set(key, { value, updated_at: updatedAt });
            return { success: true };
          }
          return { success: true };
        },
      };
      return stmt;
    },
  };

  return {
    db: db as unknown as D1Database,
    rows,
    getCreateCalls: () => createCalls,
  };
}

describe('D1 storage', () => {
  it('auto-creates table when missing and initializes default config', async () => {
    const mock = createMockD1({ startWithoutTable: true });
    const cfg = await loadConfig(mock.db);
    expect(mock.getCreateCalls()).toBe(1);
    expect(cfg.securityKey).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(cfg.providers).toEqual([]);
    expect(cfg.engines).toEqual([]);
    expect(mock.rows.size).toBe(1);
  });

  it('saves and reloads config from D1', async () => {
    const mock = createMockD1();
    const initial = await loadConfig(mock.db);
    const saved = await saveConfig(mock.db, {
      ...initial,
      agentVersionName: '2.0',
      agentVersionNumber: 2,
      securityKey: '0123456789abcdef',
      providers: [
        {
          id: 'p1',
          name: 'OpenAI',
          url: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          responseFormat: 'json_object',
          enableThinking: null,
        },
      ],
      engines: [
        {
          code: 'gpt-4o-mini',
          name: 'GPT-4o Mini',
          providerId: 'p1',
          model: 'gpt-4o-mini',
          enabled: true,
        },
      ],
    });
    expect(saved.agentVersionName).toBe('2.0');

    const reloaded = await loadConfig(mock.db);
    expect(reloaded.securityKey).toBe('0123456789abcdef');
    expect(reloaded.agentVersionNumber).toBe(2);
    expect(reloaded.providers[0].apiKey).toBe('sk-test');
    expect(reloaded.engines[0].code).toBe('gpt-4o-mini');
  });

  it('auto-creates table on saveConfig if missing', async () => {
    const mock = createMockD1({ startWithoutTable: true });
    const saved = await saveConfig(mock.db, {
      securityKey: 'abcdef0123456789',
      agentVersionName: '1.0',
      agentVersionNumber: 1,
      providers: [],
      engines: [],
      updatedAt: new Date().toISOString(),
    });
    expect(mock.getCreateCalls()).toBe(1);
    expect(saved.securityKey).toBe('abcdef0123456789');
  });

  it('rejects invalid securityKey length on save', async () => {
    const mock = createMockD1();
    await expect(
      saveConfig(mock.db, {
        securityKey: 'too-short',
        agentVersionName: '1.0',
        agentVersionNumber: 1,
        providers: [],
        engines: [],
        updatedAt: new Date().toISOString(),
      })
    ).rejects.toThrow(/16/);
  });
});
