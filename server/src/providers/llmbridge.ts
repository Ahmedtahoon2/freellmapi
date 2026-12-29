import { providerHttpError, type KeyValidationResult } from './base.js';
import { OpenAICompatProvider } from './openai-compat.js';

export const LLMBRIDGE_BASE_URL = 'https://llmbridge.org/v1';

export class LLMBridgeProvider extends OpenAICompatProvider {
  constructor() {
    super({ platform: 'llmbridge', name: 'LLM Bridge', baseUrl: LLMBRIDGE_BASE_URL });
  }

  override async validateKey(apiKey: string): Promise<KeyValidationResult> {
    const res = await this.fetchWithTimeout(`${LLMBRIDGE_BASE_URL}/models`, {
      method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${apiKey}` },
    }, 10_000, { timeoutBounds: 'request' });
    if ([401, 403].includes(res.status)) return this.validationResult(res);
    if (!res.ok) throw providerHttpError(res, 'LLM Bridge key validation is inconclusive');
    const body = await res.json().catch(() => null) as { data?: unknown; error?: unknown } | null;
    if (!Array.isArray(body?.data) || body?.error) {
      throw Object.assign(new Error('LLM Bridge returned an invalid model list'), { status: 502 });
    }
    return true;
  }
}
