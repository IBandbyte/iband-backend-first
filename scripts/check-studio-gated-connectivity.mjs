import assert from 'node:assert/strict';
import {executeStructuredAI} from '../ai/StructuredAIProviderClient.js';
import {buildSemanticInput, MOVIE_JOURNEY_INTELLIGENCE_SCHEMA, SYSTEM_INSTRUCTIONS,
        validateIntelligence} from '../ai/MovieMentorSemanticInterpreter.js';

export async function verifyGatedConnectivity() {
  assert.ok(process.env.STUDIO_ACCEPTANCE_PROVIDER_ENDPOINT, 'Gated fixture required');
  const creatorMessage = 'A lighthouse keeper finds a letter from her sister.';
  const result = await executeStructuredAI({
    task: 'movie-mentor-semantic-interpretation',
    systemInstructions: SYSTEM_INSTRUCTIONS,
    input: buildSemanticInput({message: creatorMessage}),
    schema: MOVIE_JOURNEY_INTELLIGENCE_SCHEMA,
    schemaName: 'movie_journey_intelligence',
    providerOperation: {providerOperationId: 'acceptance-connectivity', executionId: 'acceptance-connectivity',
      slotId: 'connectivity', task: 'movie-mentor-semantic-interpretation'},
  });
  assert.equal(validateIntelligence(result.structured, {creatorMessage}).valid, true);
  assert.ok(result.metadata.responseId);
}
