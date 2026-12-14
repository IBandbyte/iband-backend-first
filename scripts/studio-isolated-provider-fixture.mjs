import assert from 'node:assert/strict';
import http from 'node:http';
import {guardFixtureProvider} from './studio-spend/fixture-admission.mjs';
export function fixtureStructuredResult(requestBody,{input,understandCreatorMessage}={}){
  const schema=requestBody?.text?.format?.schema;
  const schemaName=requestBody?.text?.format?.name||"";
  if(schemaName==="movie_journey_intelligence"){
   const semantic={
    understoodContext:understandCreatorMessage?.(input?.creatorMessage) ?? [{key:"creator.intent",value:"isolated positive creator turn",evidence:"isolated positive creator turn",confidenceSource:"creator-explicit"}],
    provisionalContext:[],unresolvedContext:[],clarificationNeeded:[],readyToAdvance:true,
    recommendedStageId:null,recommendedTaskId:null,nextAction:null,resumeNote:null
   };
   return semantic;
  }
  if(["movie_mentor_story_contribution","movie_mentor_character_contribution","movie_mentor_continuity_contribution"].includes(schemaName)){
   const requiredAgent=schema?.properties?.agentId?.enum?.[0];
   const fixture={
    agentId:requiredAgent,
    confidence:0.9,
    provenance:{source:"isolated-local-provider",model:"gpt-isolated",contractVersion:"1"},
   };
   for(const field of schema?.required||[]){
    if(field in fixture)continue;
    const property=schema?.properties?.[field];
    if(property?.type==="array")fixture[field]=[];
    else if(property?.type==="boolean")fixture[field]=false;
    else if(property?.type==="number")fixture[field]=0.9;
    else if(property?.type==="string")fixture[field]=property?.enum?.[0]||"isolated";
    else if(property?.type==="object")fixture[field]={};
    else fixture[field]=null;
   }
   return fixture;
  }
  if(schemaName==="movie_mentor_synthesis"){
   const synthesis={
    text:"I understand your isolated creator request. What would you like to develop next?",
    usedContributionAgentIds:["story","character","continuity"],
    deferredContributionAgentIds:[],
    continuationObedienceClaims:[],
    conflictsHandled:[],
    confidence:0.9,
    provenance:{source:"isolated-local-provider",model:"gpt-isolated",contractVersion:"1"}
   };
   return synthesis;
  }
  return null;
}
export async function startIsolatedProvider({observeInput,understandCreatorMessage,observeEnvelope,ledger,reviewExactEnvelope}={}){
   process.env.IBAND_AI_PROVIDER='openai';
   process.env.IBAND_AI_MODEL='gpt-isolated';
   process.env.IBAND_AI_API_KEY='isolated-only';
 const providerRequests=[];
 let providerHold=null;
 const holdNextProviderResponse=(schemaName=null)=>{
  assert.equal(providerHold,null);
  let arrived,release,held=true;
  const reached=new Promise(r=>arrived=r),barrier=new Promise(r=>release=r);
  const hold={arrived,barrier,schemaName};providerHold=hold;
  return {arrived:reached,isHeld:()=>held,release:()=>{held=false;if(providerHold===hold)providerHold=null;release()}};
 };
 const handler=async(req,res,gatedBody)=>{
  let body=gatedBody??"";if(gatedBody===undefined)for await(const chunk of req)body+=chunk;
  providerRequests.push({path:req.url,method:req.method,idempotencyKey:req.headers["idempotency-key"]||null});
  let requestBody,input;
  try{
   requestBody=JSON.parse(body);
   if((observeInput||understandCreatorMessage)&&typeof requestBody?.input==='string')input=JSON.parse(requestBody.input);
  }catch{
   res.writeHead(400,{"content-type":"application/json"});
   res.end(JSON.stringify({error:{message:"Invalid isolated provider JSON"}}));
   return;
  }
  providerRequests.at(-1).schemaName=requestBody?.text?.format?.name||null;
  observeInput?.(providerRequests.at(-1).schemaName,input);
  observeEnvelope?.(providerRequests.at(-1),requestBody);

  if(providerHold&&(!providerHold.schemaName||providerHold.schemaName===requestBody?.text?.format?.name)){
   const hold=providerHold;providerHold=null;
   hold.arrived({path:req.url,method:req.method,schemaName:requestBody?.text?.format?.name,idempotencyKey:req.headers["idempotency-key"]||null});
   await hold.barrier;
  }
  const schema=requestBody?.text?.format?.schema;
  console.log("PHYSICAL POSITIVE PROVIDER SCHEMA: "+JSON.stringify({
   schemaName:requestBody?.text?.format?.name||null,
   topLevelRequired:Array.isArray(schema?.required)?schema.required:[],
   topLevelProperties:Object.keys(schema?.properties||{}),
   propertyContracts:Object.fromEntries(Object.entries(schema?.properties||{}).map(([key,value])=>[key,{type:value?.type||null,required:value?.required||[],properties:Object.keys(value?.properties||{}),itemsType:value?.items?.type||null,itemRequired:value?.items?.required||[],itemProperties:Object.fromEntries(Object.entries(value?.items?.properties||{}).map(([k,v])=>[k,{type:v?.type||null,enum:v?.enum||null}])),nextActionRequired:value?.properties?.required||[],nextActionProperties:Object.fromEntries(Object.entries(value?.properties||{}).map(([k,v])=>[k,{type:v?.type||null,enum:v?.enum||null}])),enum:value?.enum||null}])),
   model:requestBody?.model||null
  }));
  const structured=fixtureStructuredResult(requestBody,{input,understandCreatorMessage});
  if(structured){
   const name=requestBody.text.format.name;
   const id=name==='movie_journey_intelligence'?'isolated-semantic-response-1':
    name==='movie_mentor_synthesis'?'isolated-synthesis-response-1':'isolated-'+name+'-'+providerRequests.length;
   res.writeHead(200,{"content-type":"application/json"});
   res.end(JSON.stringify({id,model:'gpt-isolated',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(structured)}]}]}));
   return;
  }
  res.writeHead(503,{"content-type":"application/json"});
  res.end(JSON.stringify({error:{message:"Unimplemented isolated provider stage: "+String(requestBody?.text?.format?.name||"unknown"),type:"isolated_fixture_pending"}}));
 };
 const providerServer=http.createServer(ledger?guardFixtureProvider(ledger,handler,{reviewExactEnvelope}):handler);

   await new Promise(resolve=>providerServer.listen(0,'127.0.0.1',resolve));
   process.env.IBAND_AI_BASE_URL='http://127.0.0.1:'+providerServer.address().port+'/v1/responses';

 return {providerServer,providerRequests,holdNextProviderResponse};
 }
