// The protected Clerk acceptance only permits the exact local fixture route.
export function acceptanceProviderRequest(url, body, headers, operation) {
  const endpoint = process.env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT;
  if (endpoint === undefined) return {body, headers};
  const target = new URL(endpoint);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port ||
      target.pathname !== '/v1/responses' || endpoint !== target.origin + target.pathname ||
      url !== endpoint || body.model !== 'gpt-isolated' || !operation?.providerOperationId ||
      !operation.executionId) {
    throw Object.assign(new Error('Acceptance provider transport denied'), {
      code: 'STUDIO_ACCEPTANCE_TRANSPORT_DENIED', retryable: false,
    });
  }
  return {
    body: {...body, max_output_tokens: 1024},
    headers: {...headers, 'X-Studio-Execution': operation.executionId},
  };
}

export async function acknowledgeAcceptanceProviderResponse(url, response, operation, signal) {
  if (process.env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT === undefined || !response.ok) return;
  const receipt = response.headers.get('x-studio-receipt');
  if (!receipt) throw new Error('Acceptance provider receipt missing');
  const result = await fetch(url + '/receipt', {
    method: 'PUT', redirect: 'error', signal,
    headers: {'Idempotency-Key': operation.providerOperationId, 'X-Studio-Receipt': receipt},
  });
  if (result.status !== 204) throw new Error('Acceptance provider receipt denied');
}
