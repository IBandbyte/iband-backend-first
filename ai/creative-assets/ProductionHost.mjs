import {createProductionLifecycle} from './ProductionLifecycle.mjs';
import {createProductionMongoComposition} from './ProductionMongoComposition.mjs';
// The existing application retains ownership of its listener and Mongo client.
export function createProductionHost({collections,root,authenticate,authorize,readGenerationContext,generationEvidence,client,mediaLimits,fallback,onError,schedulerOptions,shutdownTimeoutMs}){
 if(typeof client?.startSession!=='function')throw Error('MONGO_CLIENT_REQUIRED');
 return createProductionLifecycle({initialize:()=>createProductionMongoComposition({collections,root,authenticate,authorize,readGenerationContext,generationEvidence,client,mediaLimits}),fallback,onError,schedulerOptions,shutdownTimeoutMs});
}
