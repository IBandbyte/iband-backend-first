import {
  buildSemanticInput,
  MOVIE_JOURNEY_INTELLIGENCE_SCHEMA,
  SYSTEM_INSTRUCTIONS,
  validateIntelligence,
} from '../ai/MovieMentorSemanticInterpreter.js';
import {executeStructuredAI, getStructuredAIProviderConfig} from '../ai/StructuredAIProviderClient.js';

const openAIResponses = 'https://api.openai.com/v1/responses';
const creatorMessage = 'A lighthouse keeper finds a letter from her sister.';
const config = getStructuredAIProviderConfig();
const {STUDIO_AI_PROVIDER_TEST, IBAND_AI_API_KEY} = process.env;

if (STUDIO_AI_PROVIDER_TEST !== 'true' || !IBAND_AI_API_KEY?.trim() ||
    config.provider !== 'openai' || config.url !== openAIResponses || !config.model) {
  console.error('HELD Studio AI provider check requires explicit opt-in, a development key and model, and the OpenAI Responses endpoint.');
  process.exitCode = 1;
} else {
  try {
    const result = await executeStructuredAI({
      task: 'movie-mentor-semantic-interpretation',
      systemInstructions: SYSTEM_INSTRUCTIONS,
      input: buildSemanticInput({message: creatorMessage}),
      schema: MOVIE_JOURNEY_INTELLIGENCE_SCHEMA,
      schemaName: 'movie_journey_intelligence',
    });
    const checked = validateIntelligence(result.structured, {creatorMessage});
    if (!checked.valid || !checked.intelligence || !result.metadata.responseId) {
      throw new Error('unverified-semantic-response');
    }
    console.log('PASS Studio AI provider returned a verified structured semantic response.');
  } catch {
    console.error('HELD Studio AI provider request or semantic response verification failed.');
    process.exitCode = 1;
  }
}
