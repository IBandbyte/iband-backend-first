import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {interpretMovieMentorSemantics} from '../ai/MovieMentorSemanticInterpreter.js';
import {executeStructuredAI} from '../ai/StructuredAIProviderClient.js';

const schema={type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false};
const requests=[];
const replies=['malformed','timeout','disconnect','valid','timeout'];
const server=createServer(async (req,res)=>{
 let body='';
 for await(const bytes of req)body+=bytes;
 const mode=replies[requests.length];
 requests.push({url:req.url,method:req.method,body:JSON.parse(body),id:req.headers['idempotency-key']});
 if(mode==='timeout')return;
 if(mode==='disconnect'){res.destroy();return;}
 res.setHeader('Content-Type','application/json');
 res.end(JSON.stringify({id:'response-'+mode,model:'fixture-model',
  output_text:mode==='malformed'?'{':JSON.stringify({text:'Verified fixture reply'})}));
});
await new Promise((resolve,reject)=>{
 server.once('error',reject);
 server.listen(0,'127.0.0.1',resolve);
});
Object.assign(process.env,{IBAND_AI_PROVIDER:'openai',IBAND_AI_MODEL:'fixture-model',IBAND_AI_TIMEOUT_MS:'1000',
 IBAND_AI_BASE_URL:'http://127.0.0.1:'+server.address().port+'/v1/responses',IBAND_AI_API_KEY:'fixture-only'});
const execute=n=>executeStructuredAI({task:'release-fixture',systemInstructions:'Return the expected shape.',
 input:{text:'local fixture'},schema,schemaName:'studio_release_fixture',
 providerOperation:{providerOperationId:'operation-'+n,executionId:'fixture-execution',slotId:'slot-'+n,task:'release-fixture'}});
try{
 await assert.rejects(execute(1),error=>error.code==='AI_PROVIDER_STRUCTURED_OUTPUT_SCHEMA_INVALID'&&
  error.providerEffectEvidence?.externalEffectId==='response-malformed'&&error.retryable===false);
 await assert.rejects(execute(2),{code:'AI_PROVIDER_TIMEOUT',retryable:true});
 await assert.rejects(execute(3),{code:'AI_PROVIDER_FAILED',retryable:true});
 const valid=await execute(4);
 assert.deepEqual(valid.structured,{text:'Verified fixture reply'});
 assert.equal(valid.metadata.localSchemaValidated,true);
 assert.equal(valid.metadata.providerOperationId,'operation-4');
 await assert.rejects(interpretMovieMentorSemantics({message:'Verify the local semantic timeout'}),
  {code:'SEMANTIC_PROVIDER_TIMEOUT',retryable:true});
 assert.equal(requests.length,5);
 assert.equal(requests.at(-1).body.text.format.name,'movie_journey_intelligence');
 for(const [index,request] of requests.slice(0,4).entries()){
  assert.equal(request.url,'/v1/responses');
  assert.equal(request.method,'POST');
  assert.equal(request.id,'operation-'+(index+1));
  assert.equal(request.body.model,'fixture-model');
  assert.deepEqual(request.body.text.format,{type:'json_schema',name:'studio_release_fixture',strict:true,schema});
 }
 console.log('GREEN STUDIO_LOOPBACK_PROVIDER_MALFORMED_TIMEOUT_INTERRUPTION_AND_MODEL_CONTRACT');
}finally{
 server.closeAllConnections();
 await new Promise(resolve=>server.close(resolve));
}
