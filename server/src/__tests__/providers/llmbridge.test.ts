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

describe('registered LLM Bridge adapter', () => {
  const model = 'ai-gateway/test-chat';
  const messages = [{ role: 'user' as const, content: 'hello' }];
  const apiKey = 'test-key';
  const baseUrl = 'https://llmbridge.org/v1';

  function adapter() {
    const provider = getProvider('llmbridge');
    if (!(provider instanceof LLMBridgeProvider)) throw new Error('LLM Bridge adapter is not registered');
    return provider;
  }

  it('fetches the authenticated model catalog', async () => {
    const payload = { object: 'list', data: [{ id: model, object: 'model' }] };
    const fetchMock = stubFetch(Response.json(payload));
    const result = await adapter().fetchModelCatalog(apiKey);
    expect(await result.json()).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${baseUrl}/models`, expect.objectContaining({
      method: 'GET', headers: expect.objectContaining({ Authorization: `Bearer ${apiKey}` }),
    }));
  });

  it.each([false, true])('sends an authenticated chat request (stream=%s)', async stream => {
    const common = { id: 'test-id', model, created: 1 };
    const payload = stream
      ? { ...common, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'hello' }, finish_reason: null }] }
      : { ...common, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }] };
    const fetchMock = stubFetch(stream
      ? new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
      : Response.json(payload));
    if (stream) {
      const chunks = [];
      for await (const chunk of adapter().streamChatCompletion(apiKey, messages, model)) chunks.push(chunk);
      expect(chunks).toMatchObject([payload]);
    } else {
      const result = await adapter().chatCompletion(apiKey, messages, model);
      expect(result).toMatchObject({ ...payload, _routed_via: { platform: 'llmbridge' } });
    }
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${baseUrl}/chat/completions`, expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }),
    }));
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ model, messages, stream });
  });

  it('propagates a rate-limit response through the standard provider error', async () => {
    stubFetch(Response.json({ error: { message: 'rate limited' } }, { status: 429, headers: { 'Retry-After': '2' } }));
    await expect(adapter().chatCompletion(apiKey, messages, model)).rejects.toMatchObject({ status: 429, retryAfterMs: 2000 });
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
    const fetchMock = stubFetch(Response.json({ data: [{ id: 'free-chat' }] }));
    await expect(new LLMBridgeProvider().validateKey('test-key')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://llmbridge.org/v1/models', expect.objectContaining({
      method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer test-key' },
    }));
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