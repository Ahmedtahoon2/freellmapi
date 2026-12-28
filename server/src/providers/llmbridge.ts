import { OpenAICompatProvider } from './openai-compat.js';

export const LLMBRIDGE_BASE_URL = 'https://llmbridge.org/v1';

export class LLMBridgeProvider extends OpenAICompatProvider {
  constructor() {
    super({ 
      platform: 'llmbridge', 
      name: 'LLM Bridge', 
      baseUrl: LLMBRIDGE_BASE_URL 
    });
  }

  override async validateKey(apiKey: string): Promise<boolean> {
    const res = await this.fetchWithTimeout(`${LLMBRIDGE_BASE_URL}/models`, {
      method: 'GET', 
      redirect: 'error', 
      headers: { Authorization: `Bearer ${apiKey}` },
    }, 10_000, { timeoutBounds: 'request' });
    
    if ([401, 403].includes(res.status)) {
      return false;
    }
    
    if (!res.ok) {
      throw new Error(`LLM Bridge key validation failed: ${res.status} ${res.statusText}`);
    }
    
    const body = await res.json().catch(() => null) as { data?: unknown } | null;
    if (!Array.isArray(body?.data)) {
      throw new Error('LLM Bridge returned an invalid model list');
    }
    
    return true;
  }
}