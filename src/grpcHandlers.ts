import { decryptBytes, decryptText, encryptBytes } from './crypto';
import {
  GrpcStatus,
  decodeFirstGrpcFrame,
  grpcErrorResponse,
  grpcStreamResponse,
  grpcUnaryResponse,
} from './grpc';
import { translateBatchWithLLM, type GlossaryEntry } from './llm';
import {
  decodeAgentInfoRequest,
  decodeLangItem,
  decodeTranslateRequest,
  decodeUsabilityCheckRequest,
  encodeAgentInfoResponse,
  encodeHealthCheckResponse,
  encodeResultItem,
  encodeTranslateResponse,
  encodeUsabilityCheckResponse,
  type LangItem,
} from './proto';
import { loadConfig } from './storage';
import type { AppConfig, EngineConfig, Env, ProviderConfig } from './types';

function findEngineAndProvider(
  config: AppConfig,
  engineCode: string
): { engine: EngineConfig; provider: ProviderConfig } | null {
  const engine = config.engines.find((e) => e.enabled && e.code === engineCode);
  if (!engine) return null;
  const provider = config.providers.find((p) => p.id === engine.providerId);
  if (!provider) return null;
  return { engine, provider };
}

export async function handleAgentInfo(request: Request, env: Env): Promise<Response> {
  let reqBytes: Uint8Array;
  try {
    reqBytes = decodeFirstGrpcFrame(new Uint8Array(await request.arrayBuffer()));
  } catch (err) {
    return grpcErrorResponse(request, GrpcStatus.INVALID_ARGUMENT, String(err));
  }

  const req = decodeAgentInfoRequest(reqBytes);
  const config = await loadConfig(env.CONFIG_KV);

  let keyVerificationResult = false;
  if (req.ciphertext) {
    try {
      const decrypted = await decryptText(req.ciphertext, config.securityKey);
      keyVerificationResult = decrypted === req.plaintext;
    } catch {
      keyVerificationResult = false;
    }
  }

  const enabledEngines = config.engines
    .filter((e) => e.enabled)
    .map((e) => ({ code: e.code, name: e.name }));

  const encoded = encodeAgentInfoResponse({
    agentVersionNumber: BigInt(config.agentVersionNumber),
    agentVersion: config.agentVersionName,
    engines: enabledEngines,
    keyVerificationResult,
  });

  return grpcUnaryResponse(request, encoded);
}

export async function handleUsabilityCheck(request: Request, env: Env): Promise<Response> {
  let reqBytes: Uint8Array;
  try {
    reqBytes = decodeFirstGrpcFrame(new Uint8Array(await request.arrayBuffer()));
  } catch (err) {
    return grpcErrorResponse(request, GrpcStatus.INVALID_ARGUMENT, String(err));
  }

  const req = decodeUsabilityCheckRequest(reqBytes);
  const config = await loadConfig(env.CONFIG_KV);
  const found = findEngineAndProvider(config, req.engineCode);

  return grpcStreamResponse(request, async (emit) => {
    if (!found) {
      emit(
        encodeUsabilityCheckResponse({
          ct: req.ct,
          at: BigInt(Date.now()),
          result: false,
        })
      );
      return { status: GrpcStatus.OK };
    }

    try {
      await translateBatchWithLLM({
        provider: found.provider,
        engine: found.engine,
        sourceLang: 'en',
        targetLang: 'es',
        inputs: ['Hi'],
        glossaryWords: [],
        glossaryIgnoreCase: false,
        previousTranslationInputs: [],
        customPrompt: '',
      });
      emit(
        encodeUsabilityCheckResponse({
          ct: req.ct,
          at: BigInt(Date.now()),
          result: true,
        })
      );
    } catch {
      emit(
        encodeUsabilityCheckResponse({
          ct: req.ct,
          at: BigInt(Date.now()),
          result: false,
        })
      );
    }
    return { status: GrpcStatus.OK };
  });
}

export async function handleTranslate(request: Request, env: Env): Promise<Response> {
  let reqBytes: Uint8Array;
  try {
    reqBytes = decodeFirstGrpcFrame(new Uint8Array(await request.arrayBuffer()));
  } catch (err) {
    return grpcErrorResponse(request, GrpcStatus.INVALID_ARGUMENT, String(err));
  }

  const req = decodeTranslateRequest(reqBytes);
  const config = await loadConfig(env.CONFIG_KV);
  const found = findEngineAndProvider(config, req.engineCode);

  if (!found) {
    return grpcErrorResponse(
      request,
      GrpcStatus.NOT_FOUND,
      `No enabled translator found for engineCode: ${req.engineCode}`
    );
  }

  // Decrypt inputDataList (each item is AES-128-CBC encrypted protobuf LangItem)
  let langItems: LangItem[];
  try {
    langItems = await Promise.all(
      req.inputDataList.map(async (item) => {
        if (!item.trim()) {
          return { inputLang: '', inputItemList: [] };
        }
        const bytes = await decryptBytes(item, config.securityKey);
        return decodeLangItem(bytes);
      })
    );
  } catch {
    return grpcErrorResponse(
      request,
      GrpcStatus.PERMISSION_DENIED,
      'Failed to decrypt inputDataList (check securityKey)'
    );
  }

  // Decrypt optional context items
  const previousTranslationInputs: string[] = [];
  for (const prev of req.previousTranslationInputs) {
    if (!prev.trim()) continue;
    try {
      previousTranslationInputs.push(await decryptText(prev, config.securityKey));
    } catch {
      // Match GTransAgent: ignore decrypt errors on optional context
    }
  }

  let customPrompt = '';
  if (req.customPrompt.trim()) {
    try {
      customPrompt = await decryptText(req.customPrompt, config.securityKey);
    } catch {
      customPrompt = '';
    }
  }

  const totalCount = langItems.reduce((sum, li) => sum + li.inputItemList.length, 0);

  return grpcStreamResponse(request, async (emit) => {
    if (totalCount === 0) {
      emit(
        encodeTranslateResponse({
          requestId: req.requestId,
          outputDataList: [],
          isAllItemTransFinished: true,
        })
      );
      return { status: GrpcStatus.OK };
    }

    let finishedCount = 0;
    let firstError: string | null = null;

    // Translate each LangItem group concurrently and stream results as they finish
    await Promise.all(
      langItems.map(async (langItem) => {
        const items = langItem.inputItemList;
        if (items.length === 0) return;

        const inputs = items.map((it) => it.input);
        const glossaryWords: GlossaryEntry[] = [];
        for (const it of items) {
          for (const g of it.glossaryList) {
            glossaryWords.push({ srcWords: g.srcWords, targetWords: g.targetWords });
          }
        }
        const glossaryIgnoreCase = items[0]?.glossaryIgnoreCase ?? false;

        try {
          const translated = await translateBatchWithLLM({
            provider: found.provider,
            engine: found.engine,
            sourceLang: langItem.inputLang || req.sourceLang,
            targetLang: req.targetLang,
            inputs,
            glossaryWords,
            glossaryIgnoreCase,
            previousTranslationInputs,
            customPrompt,
          });

          const encryptedOutputs = await Promise.all(
            items.map(async (it, idx) => {
              const resultBytes = encodeResultItem({
                id: it.id,
                result: translated[idx] ?? it.input,
              });
              return encryptBytes(resultBytes, config.securityKey);
            })
          );

          finishedCount += items.length;
          emit(
            encodeTranslateResponse({
              requestId: req.requestId,
              outputDataList: encryptedOutputs,
              isAllItemTransFinished: finishedCount >= totalCount,
            })
          );
        } catch (err) {
          firstError = firstError ?? (err instanceof Error ? err.message : String(err));
          finishedCount += items.length;
        }
      })
    );

    if (firstError) {
      return { status: GrpcStatus.INTERNAL, message: firstError };
    }
    return { status: GrpcStatus.OK };
  });
}

export function handleHealthCheck(request: Request): Response {
  return grpcUnaryResponse(request, encodeHealthCheckResponse(true));
}
