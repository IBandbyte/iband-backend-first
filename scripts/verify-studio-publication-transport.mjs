import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {acceptanceProviderRequest} from '../ai/MovieMentorAcceptanceProviderTransport.js';
import {retrieveMovieMentorProviderResponse} from '../ai/MovieMentorProviderRecoveryAdapter.js';
import {getStructuredAIProviderConfig,transportTargetFromConfig} from '../ai/StructuredAIProviderClient.js';

const workflow=await readFile(new URL('../.github/workflows/verify-studio-genuine-clerk-development.yml',import.meta.url),'utf8');
assert.match(workflow,/environment: studio-clerk-development/);
assert.match(workflow,/branches: \[verify\/christmas-studio-backend-authority\]/);
assert.match(workflow,/git -C frontend apply --index --binary/);
assert.match(workflow,/5896563f9e9324dbad2f5d7571e90560f85968ca/);
assert.match(workflow,/8f1a121ff0f33e277c5e6d28b123e0391825446b/);
assert.match(workflow,/STUDIO_AI_PROVIDER_TEST: 'false'/);
assert.match(workflow,/STUDIO_PRODUCTION_BUDGET_CLERK: 'true'/);
assert.match(workflow,/STUDIO_CREATIVE_ASSETS_PHYSICAL: 'true'/);
assert.match(workflow,/mongodb:\/\/127\.0\.0\.1:27017\/studio_genuine_application\?replicaSet=rs0/);
assert.doesNotMatch(workflow,/api\.openai\.com|IBAND_AI_API_KEY|studio-ai-development/);
const source=await readFile(new URL('./verify-studio-genuine-clerk-application.mjs',import.meta.url),'utf8');
assert.match(source,/verifyGatedConnectivity\(\)/);
assert.match(source,/STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT:env\.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT/);
assert.match(source,/if\(genuineAI\)throw Error\('paid-provider-mode-disabled-in-acceptance-package'\)/);
for(const file of ['MovieMentorSemanticInterpreter.js','StructuredAIProviderClient.js']) {
  const client=await readFile(new URL('../ai/'+file,import.meta.url),'utf8');
  assert.match(client,/acceptanceProviderRequest\(url,body,headers,operation\)/);
}
const endpoint='http://127.0.0.1:32019/v1/responses';
process.env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT=endpoint;
process.env.IBAND_AI_PROVIDER='openai';
process.env.IBAND_AI_BASE_URL=endpoint;
process.env.IBAND_AI_MODEL='gpt-isolated';
process.env.IBAND_AI_API_KEY='fixture-only';
const operation={providerOperationId:'fixture-operation',executionId:'fixture-execution'};
assert.equal(acceptanceProviderRequest(endpoint,{model:'gpt-isolated'}, {},operation).body.max_output_tokens,1024);
for(const url of ['https://api.openai.com/v1/responses',endpoint+'/foreign','http://localhost:32019/v1/responses']){
  assert.throws(()=>acceptanceProviderRequest(url,{model:'gpt-isolated'}, {},operation),
    {code:'STUDIO_ACCEPTANCE_TRANSPORT_DENIED'});
}
const originalFetch=globalThis.fetch;
let attempted=0;
globalThis.fetch=async()=>{attempted++;throw new Error('transport was invoked');};
try {
  await assert.rejects(retrieveMovieMentorProviderResponse({
    method:'retrieve-known-response-id',providerOperationId:operation.providerOperationId,
    externalEffectId:'fixture-response',providerTarget:transportTargetFromConfig(getStructuredAIProviderConfig()),
  }),{code:'STUDIO_ACCEPTANCE_RECOVERY_TRANSPORT_DENIED'});
  assert.equal(attempted,0);
}finally{globalThis.fetch=originalFetch;}
console.log('GREEN STUDIO_PUBLICATION_TRANSITIVE_PROVIDER_TRANSPORT_FAILS_CLOSED');
console.log('GREEN STUDIO_CLERK_PACKAGE_PINS_RECONCILED_FRONTEND_AND_LOOPBACK_ONLY');
