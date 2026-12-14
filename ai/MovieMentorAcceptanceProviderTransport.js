const COUNTED_MODEL = 'gpt-5.4-mini-2026-03-17';

export function usesCountedFixture() {
  return process.env.STUDIO_COUNTED_PROVIDER_FIXTURE !== undefined;
}

// The protected Clerk acceptance only permits the exact local fixture route.
export function acceptanceProviderRequest(url, body, headers, operation) {
  const endpoint = process.env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT;
  const counted = usesCountedFixture();
  if (endpoint === undefined && !counted) return {body, headers};
  const deny = () => Object.assign(new Error('Acceptance provider transport denied'), {
    code: 'STUDIO_ACCEPTANCE_TRANSPORT_DENIED', retryable: false,
  });
  if (!endpoint || (counted && (process.env.STUDIO_COUNTED_PROVIDER_FIXTURE !== 'synthetic-only' ||
      !/^[-a-f0-9]{64}$/.test(process.env.STUDIO_COUNTED_PROVIDER_SESSION ?? '') ||
      process.env.NODE_ENV !== 'test' || process.env.IBAND_AI_API_KEY || process.env.OPENAI_API_KEY))) {
    throw deny();
  }
  const target = new URL(endpoint);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port ||
      target.pathname !== '/v1/responses' || endpoint !== target.origin + target.pathname ||
      url !== endpoint || body.model !== (counted ? COUNTED_MODEL : 'gpt-isolated') ||
      !operation?.providerOperationId ||
      !operation.executionId) {
    throw deny();
  }
  return {
    body: {...body, max_output_tokens: 1024,
      ...(counted ? {store: false, truncation: 'disabled', service_tier: 'default'} : {})},
    headers: {...headers, 'X-Studio-Execution': operation.executionId,
      ...(counted ? {'X-Studio-Broker-Session': process.env.STUDIO_COUNTED_PROVIDER_SESSION} : {})},
  };
}

export async function acknowledgeAcceptanceProviderResponse(url, response, operation, signal) {
  // The counted broker durably settles the upstream receipt before replying.
  if (usesCountedFixture() || process.env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT === undefined || !response.ok) return;
  const receipt = response.headers.get('x-studio-receipt');
  if (!receipt) throw new Error('Acceptance provider receipt missing');
  const result = await fetch(url + '/receipt', {
    method: 'PUT', redirect: 'error', signal,
    headers: {'Idempotency-Key': operation.providerOperationId, 'X-Studio-Receipt': receipt},
  });
  if (result.status !== 204) throw new Error('Acceptance provider receipt denied');
}
