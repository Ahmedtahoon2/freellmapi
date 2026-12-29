import { afterEach, describe, expect, it, vi } from 'vitest';
import { getProvider, getAllProviders } from '../../providers/index.js';
import { AUTH_JSON_PROVIDER_MAP, detectPlatform } from '../../lib/key-parser.js';
import { LLMBridgeProvider } from '../../providers/llmbridge.js';

const ORIGINAL_FETCH = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  vi.restoreAllMocks();
});

/** Stub fetch to respond to exactly one request and return the given Response-like. */
function stubFetch(response: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function jsonResponse(status: number, body: unknown, statusText = 'OK') {
  return {
    status,
    ok: status >= 200 && status < 300,
    statusText,
    headers: new Map(),
    json: async () => body,
  };
}

describe('llmbridge provider registration', () => {
  it('registers an LLM Bridge provider', () => {
    const provider = getProvider('llmbridge');
    expect(provider).toBeDefined();
    expect(provider!.platform).toBe('llmbridge');
    expect(provider!.name).toBe('LLM Bridge');
  });

  it('points at the documented OpenAI-compatible base URL', () => {
    const provider = getProvider('llmbridge') as unknown as { baseUrl: string };
    expect(provider.baseUrl).toBe('https://llmbridge.org/v1');
  });

  it('is included in getAllProviders', () => {
    const all = getAllProviders();
    expect(all.find(p => p.platform === 'llmbridge')).toBeDefined();
  });

  it('resolves from the .env prefix', () => {
    expect(detectPlatform('LLMBRIDGE_')).toBe('llmbridge');
    expect(detectPlatform('LLM_BRIDGE_')).toBe('llmbridge');
  });

  it('resolves from auth.json aliases', () => {
    expect(AUTH_JSON_PROVIDER_MAP['llmbridge']).toBe('llmbridge');
    expect(AUTH_JSON_PROVIDER_MAP['llm-bridge']).toBe('llmbridge');
  });
});

describe('llmbridge validateKey', () => {
  it('returns valid=false on 401 with a structured error body', async () => {
    stubFetch(jsonResponse(401, { error: { message: 'invalid key' } }, 'Unauthorized'));
    const result = await new LLMBridgeProvider().validateKey('bad_key');
    expect(result).toEqual({
      valid: false,
      error: 'LLM Bridge key validation failed (HTTP 401): invalid key',
    });
  });

  it('returns valid=false on 403 without an error body', async () => {
    stubFetch(jsonResponse(403, {}, 'Forbidden'));
    const result = await new LLMBridgeProvider().validateKey('bad_key');
    expect(result).toEqual({ valid: false, error: 'LLM Bridge key validation failed (HTTP 403): Forbidden' });
  });

  it('returns true on 200 with a model list', async () => {
    stubFetch(jsonResponse(200, { data: [{ id: 'free-chat', object: 'model', created: 0, owned_by: 'llmbridge' }] }));
    await expect(new LLMBridgeProvider().validateKey('any_key')).resolves.toBe(true);
  });

  it('throws when the 200 payload has no model list', async () => {
    stubFetch(jsonResponse(200, { error: 'nope' }));
    await expect(new LLMBridgeProvider().validateKey('any_key')).rejects.toMatchObject({
      status: 502,
      message: 'LLM Bridge returned an invalid model list',
    });
  });

  it('throws an inconclusive-provider error on other non-OK statuses', async () => {
    stubFetch(jsonResponse(502, { error: 'bad gateway' }, 'Bad Gateway'));
    await expect(new LLMBridgeProvider().validateKey('bad_key')).rejects.toMatchObject({
      status: 502,
      message: 'LLM Bridge key validation is inconclusive',
      providerRejection: 'upstream',
    });
  });

  it('propagates transport failures', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('fetch failed')) as unknown as typeof fetch;
    await expect(new LLMBridgeProvider().validateKey('any_key')).rejects.toThrow('fetch failed');
  });
});