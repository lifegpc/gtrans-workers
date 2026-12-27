export interface Env {
  CONFIG_KV: KVNamespace;
  ASSETS?: Fetcher;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  DEV_BYPASS_ACCESS?: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  /** Full chat completions endpoint URL, e.g. https://api.openai.com/v1/chat/completions */
  url: string;
  apiKey: string;
  /** Optional custom HTTP headers sent with every upstream request */
  headers?: Record<string, string>;
  /** Whether to send response_format: { type: "json_object" } */
  responseFormat: 'json_object' | 'none';
  /**
   * Tri-state thinking switch (matches GTransAgent OpenAITranslator.kt):
   * - null: unset (send nothing, keep model default)
   * - false: send reasoning_effort: "minimal"
   * - true: keep model default
   */
  enableThinking: boolean | null;
  temperature?: number | null;
  systemPrompts?: string;
  userPrompts?: string;
}

export interface EngineConfig {
  code: string;
  name: string;
  providerId: string;
  model: string;
  enabled: boolean;
  /** Optional per-engine overrides */
  enableThinking?: boolean | null;
  systemPrompts?: string;
  userPrompts?: string;
}

export interface AppConfig {
  securityKey: string;
  agentVersionName: string;
  agentVersionNumber: number;
  providers: ProviderConfig[];
  engines: EngineConfig[];
  updatedAt: string;
}

export interface AccessIdentity {
  email: string;
  sub: string;
  bypass: boolean;
}
