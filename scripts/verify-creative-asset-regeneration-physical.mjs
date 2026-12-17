import {verifySceneRevision} from './verify-scene-revision-witness.mjs';
import {createProductionBudgetProjectStore} from '../ai/creative-assets/ProductionBudgetProjectStore.mjs';
import {verifyPhysicalBudget} from './verify-production-budget-witness.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import express from 'express';
import mongoose from 'mongoose';
import {createMediaProviderCapabilityRegistry} from '../ai/creative-assets/MediaProviderCapabilityRegistry.mjs';
import {mediaAttemptEvidenceDigest} from '../ai/creative-assets/GenerationFailureReview.mjs';
import {createMediaTariffRegistry} from '../ai/creative-assets/MediaTariffRegistry.mjs';
import {CREATIVE_ASSET_COLLECTIONS,prepareMovieMentorCreativeAssetIngress} from '../ai/creative-assets/MovieMentorCreativeAssetIngress.mjs';
import {prepareCreativeAssetBrowserCollections} from './verify-studio-creative-assets-browser.mjs';

const owner='synthetic-creator',stranger='synthetic-other-creator',film='synthetic-film';
const family='fixture-family',versionId='selected-version',anotherVersion='earlier-version';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function port(){
 const socket=net.createServer();
 socket.listen(0,'127.0.0.1');
 await once(socket,'listening');
 const value=socket.address().port;
 await new Promise(resolve=>socket.close(resolve));
 return value;
}

async function snapshotMedia(root){
 const entries=await readdir(root,{recursive:true,withFileTypes:true});
 const paths=entries.filter(entry=>entry.isFile()).map(entry=>join(entry.parentPath??entry.path,entry.name)).sort();
 return Promise.all(paths.map(async path=>[path.slice(root.length),hash(await readFile(path))]));
}

const mongo=process.env.STUDIO_TEST_MONGOD;
assert.ok(mongo?.startsWith('/'),'absolute reviewed local mongod path required');
const root=await mkdtemp(join(tmpdir(),'studio-regeneration-'));
const dbRoot=await mkdtemp(join(root,'mongo-'));
const media=await mkdtemp(join(root,'media-'));
const databasePort=await port();
const budgeting=process.env.STUDIO_PRODUCTION_BUDGET_PHYSICAL==='true';
const sceneReviews=process.env.STUDIO_SCENE_REVIEW_PHYSICAL==='true';
const child=spawn(mongo,['--bind_ip','127.0.0.1','--port',String(databasePort),'--dbpath',dbRoot,
 ...(budgeting?['--replSet','budgetFixture','--oplogSize','16']:[]),'--wiredTigerCacheSizeGB','0.25','--wiredTigerEngineConfigString','log=(file_max=10MB)'],{stdio:'ignore'});
const exited=once(child,'exit');
const client=new mongoose.mongo.MongoClient('mongodb://127.0.0.1:'+databasePort+'/studio_regeneration_fixture?directConnection=true',
 {serverSelectionTimeoutMS:350});
let server,binding;
const originalFetch=globalThis.fetch;
let escaped=0;
try{
 for(let step=0;step<50;step++){
  try{await client.connect();break;}catch(error){if(child.exitCode!==null||step===49)throw error;await delay(100);}
 }
 if(budgeting){
  const admin=client.db('admin');
  await admin.command({replSetInitiate:{_id:'budgetFixture',members:[{_id:0,host:'127.0.0.1:'+databasePort}]}});
  for(let attempt=0;attempt<100;attempt++){
   if((await admin.command({hello:1})).isWritablePrimary)break;
   if(attempt===99)throw Error('Could not start isolated budget replica set');
   await delay(100);
  }
 }
 const db=client.db();
 await prepareCreativeAssetBrowserCollections(db);
 const diagnosis=process.env.STUDIO_GENERATION_DIAGNOSIS_PHYSICAL==='true';
 const quotes=process.env.STUDIO_GENERATION_QUOTE_PHYSICAL==='true';
 const attempts=db.collection('synthetic_media_attempts');
 const provider='synthetic-media-provider';
 const model='synthetic-qualified-model';
 const profile={kind:'image',width:640,height:480,durationMs:null,referenceKinds:[null,'video']};
 const now=()=>new Date('2030-03-01T00:00:00.000Z');
 let quoteTime=now().getTime();
 const documentation={source:'fixture://reviewed-documentation/v1',digest:'a'.repeat(64),
  verifiedAt:'2030-01-01T00:00:00.000Z',expiresAt:'2031-01-01T00:00:00.000Z',profiles:[profile]};
 const qualification={...documentation,source:'fixture://local-physical-evidence/v1',digest:'b'.repeat(64),
  documentationDigest:documentation.digest,qualities:['reference-fidelity']};
 const entry={provider,model,environment:'synthetic',closedScope:true,documentation};
 const balancedModel='synthetic-balanced-model',qualityModel='synthetic-quality-model';
 const capabilities=diagnosis||quotes?createMediaProviderCapabilityRegistry({now,records:[
  {...entry,qualification},
  {...entry,model:balancedModel,qualification:{...qualification,qualities:['reference-fidelity','scene-continuity']}},
  {...entry,model:qualityModel,qualification:{...qualification,qualities:['reference-fidelity','scene-continuity','visual-detail']}},
  {...entry,model:'synthetic-documented-model'},
  {...entry,model:'synthetic-unbounded-scope-model',closedScope:false},
  {...entry,model:'synthetic-stale-model',documentation:{...documentation,expiresAt:'2030-02-01T00:00:00.000Z'}},
  {...entry,model:'synthetic-expired-qualification',qualification:{...qualification,expiresAt:'2030-02-01T00:00:00.000Z'}},
 ]}):undefined;
 const market={currency:'USD',region:'synthetic-test-region',serviceTier:'synthetic-standard'};
 const rate=(model,creditUnits,micros)=>({provider,model,...market,environment:'synthetic',
  profile:{kind:'image',width:640,height:480,durationMs:null,referenceKind:null},
  provenance:{...documentation,source:'fixture://reviewed-tariff/v1',digest:'d'.repeat(64)},
  creatorPricing:{creditUnits,microsPerCredit:'12345',provenance:{...documentation,source:'fixture://credit-policy/v1',digest:'e'.repeat(64)}},
  components:{request:{unit:'request',micros,perUnits:3},output:null,duration:null,reference:null,
   input:{unit:'byte',micros:'10',perUnits:3,expectedUnits:2000,maximumUnits:3000},transfer:null,storage:null,other:null},
 });
 const tariffRows=[rate(model,2,'10001'),rate(balancedModel,3,'20001'),rate(qualityModel,5,'30001')];
 let catalogue=quotes?createMediaTariffRegistry({records:tariffRows}):undefined;
 const entitlement=db.collection('movie_mentor_inference_entitlement');
 const reservations=db.collection('movie_mentor_inference_spend_reservation');
 if(quotes){
  await entitlement.createIndex({principalId:1},{unique:true});
  await reservations.createIndex({reservationId:1},{unique:true});
  await entitlement.insertOne({domain:'iband.movie-mentor.inference-spend',schema:1,principalId:owner,status:'active',
   remainingUnits:6,reservedUnits:0,consumedUnits:0,entitlementRevision:1});
  const incomplete=structuredClone(tariffRows[0]);
  delete incomplete.components.storage;
  assert.throws(()=>createMediaTariffRegistry({records:[incomplete]}),/MEDIA_TARIFF_INCOMPLETE/);
  const unknownUnits=structuredClone(tariffRows[0]);
  unknownUnits.components.input.maximumUnits=null;
  assert.throws(()=>createMediaTariffRegistry({records:[unknownUnits]}),/MEDIA_TARIFF_BILLING_COMPONENT_INVALID/);
 }
 if(diagnosis){
  await attempts.createIndex({attemptId:1},{unique:true});
  assert.throws(()=>createMediaProviderCapabilityRegistry({records:[entry,entry]}),/MEDIA_MODEL_DUPLICATE/);
  assert.throws(()=>createMediaProviderCapabilityRegistry({records:[{...entry,
   qualification:{...qualification,documentationDigest:'c'.repeat(64)}}]}),/MEDIA_QUALIFICATION_BINDING_INVALID/);
 }
 let versionReadBarrier,beforeResultAuthentication,sessionActive=true;
 const collections=Object.fromEntries(Object.values(CREATIVE_ASSET_COLLECTIONS).map(name=>[name,db.collection(name)]));
 // Use real Mongo reads and writes. This hook only schedules a physical concurrent request.
 const versions=collections[CREATIVE_ASSET_COLLECTIONS.versions];
 const findVersion=versions.findOne.bind(versions);
 versions.findOne=async(...args)=>{
  const result=await findVersion(...args);
  if(versionReadBarrier&&args[0]?.versionId===versionId){
   const run=versionReadBarrier;versionReadBarrier=null;await run();
  }
  return result;
 };
 const boundDb={collection:name=>collections[name]??db.collection(name)};
 const scenes=[{id:'scene-1',text:'Synthetic scene at dawn'},{id:'scene-2',text:'Synthetic scene at dusk'}];
 const projects=db.collection('projects');
 if(budgeting)await projects.insertOne({_id:film,ownerId:owner,revision:1,state:{scenes}});
 const productionBudgetStore=budgeting?createProductionBudgetProjectStore({projects,client,async readScope(actor,projectId,session){
  if(actor!==owner||projectId!==film)return null;
  const project=await projects.findOne({_id:projectId,ownerId:actor},{session});
  return project?{project,scenes:project.state.scenes,...(project.productionBudget??{revision:0,history:[]})}:null;
 }}):undefined;
 let bundle;
 if(quotes||sceneReviews){
  const frontend=resolve('frontend');
  const requireFrontend=createRequire(join(frontend,'package.json'));
  const {build}=requireFrontend('esbuild');
  bundle=await build({stdin:{resolveDir:frontend,contents:
   `import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {createProductionWorkspaceReact} from './src/components/studio/mentor/creative-assets/ProductionWorkspaceReact.mjs';
    const Workspace=createProductionWorkspaceReact(React);
    const getToken=async()=>${JSON.stringify(owner)};
    createRoot(document.getElementById('root')).render(React.createElement(Workspace,{
     projectId:${JSON.stringify(film)},sessionId:'synthetic-quote-browser-session',authenticated:true,getToken,
    }));`},bundle:true,format:'esm',write:false,minify:true});
 }
 async function startFixture(port=0){
 const app=express();
 if(bundle){
  app.get('/synthetic-quote-workbench',(_req,res)=>res.type('html').send(
   '<!doctype html><html lang="en"><meta charset="utf-8"><title>Synthetic quote court</title><div id="root"></div><script type="module" src="/synthetic-quote-fixture.mjs"></script></html>'));
  app.get('/synthetic-quote-fixture.mjs',(_req,res)=>res.type('js').send(bundle.outputFiles[0].text));
 }
 binding=prepareMovieMentorCreativeAssetIngress({app,connection:{readyState:1,db:boundDb,getClient:()=>client},
  generationEvidence:diagnosis||quotes?{capabilities,readAttempt:({attemptId})=>attempts.findOne({attemptId}),
   ...(quotes?{readTariffs:()=>catalogue,quoteClock:()=>new Date(quoteTime)}:{})}:undefined,
  env:{MOVIE_MENTOR_CREATIVE_ASSETS_ENABLED:'true',MOVIE_MENTOR_CREATIVE_MEDIA_ROOT:media}});
 await binding.start({async authenticateOwner(syntheticIdentity){
  if(beforeResultAuthentication)await beforeResultAuthentication();
  if(sessionActive&&syntheticIdentity==='synthetic-rotated-owner-session')return owner;
  return sessionActive&&[owner,stranger].includes(syntheticIdentity)?syntheticIdentity:null;
 },authorizeCreativeAssetProject(actor,project){return actor===owner&&project===film;},productionBudgetStore,
 readGenerationContext(actor,project){return actor===owner&&project===film?{
  stamp:['synthetic-film-revision-1'],brief:'Synthetic film brief',script:'',approvals:[],
  scenes,creatorTruth:[{key:'creatorDecision.semantic.scene.light',
   decisionKey:'semantic.scene.light',decisionId:'saved-lighting',value:'dawn',current:true,
   authority:'creator',confidenceSource:'creator-confirmed'}],
 }:null;}});
 server=app.listen(port,'127.0.0.1');
 await once(server,'listening');
 }
 await startFixture();
 const base='http://127.0.0.1:'+server.address().port;
 globalThis.fetch=(input,options)=>{
  if(new URL(input).origin!==base){escaped++;throw Error('Fixture cannot access a provider');}
  return originalFetch(input,options);
 };
 const post=(name,body,{actor=owner,project=film,binary=false}={})=>fetch(base+'/production/'+project+'/'+name,{
  method:'POST',headers:{...(actor?{authorization:'Bearer '+actor}:{}),
   'content-type':binary?'application/octet-stream':'application/json'},body:binary?body:JSON.stringify(body)
 });
 async function ok(name,body,options){
  const response=await post(name,body,options);
  const payload=await response.json();
  assert.equal(response.status,200,name+': '+JSON.stringify(payload));
  return payload;
 }

 const makeVersion=async(id,color,parentVersionId)=>{
  const file=join(root,id+'.mp4');
  execFileSync('/usr/bin/ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i',
   'color=c='+color+':s=160x120:r=25:d=1','-c:v','libx264','-threads','1','-pix_fmt','yuv420p',file]);
  const receipt=await ok('ingest/video',await readFile(file),{binary:true});
  const assetId='asset-'+id;
  await ok('registerAsset',{assetId,kind:'video',receipt});
  return ok('appendVersion',{assetId,familyId:family,versionId:id,parentVersionId});
 };
 const earlier=await makeVersion(anotherVersion,'red',null);
 const chosen=await makeVersion(versionId,'blue',earlier.versionId);
 await ok('selectVersion',{familyId:family,versionId,expectedRevision:0});
 const clips=[
  {clipId:'selected-segment',familyId:family,versionId,track:'video',startMs:0,inMs:0,outMs:500},
  {clipId:'alternate-segment',familyId:family,versionId:anotherVersion,track:'video',startMs:500,inMs:0,outMs:500},
 ];
 const cut=await ok('saveCut',{cutId:'fixture-cut',clips});
 const request={familyId:family,baseVersionId:versionId,expectedSelectionRevision:1,expectedApprovalRevision:1};
 const beforeApproval=await ok('analyzeRegeneration',{...request,expectedApprovalRevision:0});
 assert.deepEqual(beforeApproval.approval,{revision:0,cutId:null,cutDigest:null,
  sourceSegments:[],otherFamilyVersionSegments:[]});
 await ok('approveCut',{cutId:cut.cutId,cutDigest:cut.cutDigest,expectedRevision:0});
 const snapshotDb=async()=>({
  names:(await db.listCollections({}, {nameOnly:true}).toArray()).map(row=>row.name).sort(),
  rows:await Promise.all(Object.values(collections).map(collection=>collection.find().sort({_id:1}).toArray()))
 });
 const beforeDb=await snapshotDb(),beforeMedia=await snapshotMedia(media);
 const response=await post('analyzeRegeneration',request);
 assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'private, no-store');
 const analysis=await response.json();
 assert.equal(analysis.source.versionDigest,chosen.digest);
 assert.equal(analysis.source.assetDigest,chosen.assetDigest);
 assert.equal(analysis.approval.cutDigest,cut.cutDigest);
 assert.deepEqual(analysis.approval.sourceSegments.map(item=>item.clipId),['selected-segment']);
 assert.deepEqual(analysis.approval.otherFamilyVersionSegments.map(item=>item.clipId),['alternate-segment']);
 assert.equal(analysis.generationAuthorized,false);
 assert.equal(analysis.pricing,'unverified');
 assert.match(analysis.analysisDigest,/^[a-f0-9]{64}$/);
 assert.deepEqual(await ok('analyzeRegeneration',request),analysis);
 const denialCases=[
  [{...request,expectedSelectionRevision:0},{},409],
  [{...request,expectedApprovalRevision:0},{},409],
  [{...request,baseVersionId:anotherVersion},{},409],
  [{...request,quotedCost:0},{},409],
  [{...request,projectId:film},{},400],
  [request,{actor:stranger},403],
  [request,{actor:null},401],
  [request,{project:'synthetic-foreign-film'},403],
 ];
 for(const [body,options,status] of denialCases)assert.equal((await post('analyzeRegeneration',body,options)).status,status);
 assert.deepEqual(await snapshotDb(),beforeDb);
 assert.deepEqual(await snapshotMedia(media),beforeMedia);
 const selectedRow={ownerId:owner,projectId:film,familyId:family,versionId};
 assert.equal((await versions.updateOne(selectedRow,{$set:{digest:'a'.repeat(64)}})).modifiedCount,1);
 assert.equal((await post('analyzeRegeneration',request)).status,409);
 assert.equal((await versions.updateOne(selectedRow,{$set:{digest:chosen.digest}})).modifiedCount,1);
 assert.deepEqual(await snapshotDb(),beforeDb);
 assert.equal(escaped,0);
 console.log('GREEN REGENERATION_PHYSICAL_AUTHORIZED_IMPACT_BOUND_AND_ZERO_WRITES_OR_PROVIDER_SENDS');

 const sourceRequest={...request,expectedAnalysisDigest:analysis.analysisDigest};
 const source=await ok('checkRegenerationSource',sourceRequest);
 assert.deepEqual(source,{projectId:film,analysisDigest:analysis.analysisDigest,versionDigest:chosen.digest,
  sourceVerified:true,generationAuthorized:false,pricing:'unverified'});
 assert.equal((await post('checkRegenerationSource',{...sourceRequest,expectedAnalysisDigest:'0'.repeat(64)})).status,409);
 assert.equal((await post('checkRegenerationSource',{...sourceRequest,provider:'synthetic-provider'})).status,409);
 assert.equal((await post('checkRegenerationSource',sourceRequest,{actor:stranger})).status,403);
 const asset=await ok('readAsset',{assetId:chosen.assetId});
 const privatePath=join(media,owner,film,asset.kind,asset.objectId);
 const original=await readFile(privatePath);
 const changed=Buffer.from(original);
 changed[changed.length-1]^=1;
 try{
  await writeFile(privatePath,changed);
  assert.equal((await post('checkRegenerationSource',sourceRequest)).status,409);
 }finally{await writeFile(privatePath,original);}
 assert.deepEqual(await snapshotMedia(media),beforeMedia);
 assert.deepEqual(await snapshotDb(),beforeDb);
 assert.equal(escaped,0);
 console.log('GREEN REGENERATION_PHYSICAL_SOURCE_CHECK_REJECTS_SUBSTITUTION_AND_CHANGED_BYTES');

 if(diagnosis){
  const draft={intent:'Synthetic intent',prompt:'Synthetic original prompt',sceneId:'scene-1',reference:null,
   requirements:{story:{value:'Synthetic beat',notApplicable:false,decisionId:''},
    lighting:{value:'midnight',notApplicable:false,decisionId:'saved-lighting'},
    ...Object.fromEntries(['character','wardrobe','props','location','sceneContinuity']
      .map(key=>[key,{value:'',notApplicable:true,decisionId:''}]))},
   output:{kind:'image',width:640,height:480,durationMs:null}};
  const prepare=async()=>({...{impact:sourceRequest,draft},expectedPreparationDigest:
   (await ok('reviewGenerationPreparation',{impact:sourceRequest,draft})).preparationDigest});
  const preparation=await prepare();
  const input={preparation,attemptId:null,observation:null,model:{provider,model},qualityPriority:'reference-fidelity'};
  const binding={domain:'movie-mentor-media-generation-attempt-v1',ownerId:owner,projectId:film,
   preparationDigest:preparation.expectedPreparationDigest,provider,model,environment:'synthetic',receiptDigest:'c'.repeat(64)};
  const records=[
   {...binding,attemptId:'technical',execution:'terminal-technical-failure',failureCode:'service-unavailable',billing:'recorded'},
   {...binding,attemptId:'uncertain-execution',execution:'unknown',failureCode:null,billing:'recorded'},
   {...binding,attemptId:'uncertain-billing',execution:'terminal-result',failureCode:null,billing:'unknown'},
   {...binding,attemptId:'technical-uncertain-billing',execution:'terminal-technical-failure',failureCode:'execution-error',billing:'unknown'},
   {...binding,attemptId:'wrong-project',projectId:'another-film',execution:'unknown',failureCode:null,billing:'unknown'},
   {...binding,attemptId:'wrong-digest',preparationDigest:'0'.repeat(64),execution:'unknown',failureCode:null,billing:'unknown'},
   {...binding,attemptId:'tampered',execution:'unknown',failureCode:null,billing:'unknown'},
  ].map(row=>({...row,evidenceDigest:mediaAttemptEvidenceDigest(row)}));
  records.at(-1).billing='recorded';
  await attempts.insertMany(records);
  const immutable=await attempts.find().sort({_id:1}).toArray();
  const review=async changes=>{
   const result=await ok('reviewGenerationFailure',{...input,...changes});
   assert.deepEqual([result.generationAuthorized,result.retryAuthorized,result.chargeAuthorized,
    result.selection.recommendationEligible,result.selection.pricing],[false,false,false,false,'unverified']);
   return result;
  };
  const expectCategories=(result,expected)=>assert.deepEqual(result.findings.map(item=>item.category),expected);
  const diagnosed=await review({attemptId:'technical'});
  expectCategories(diagnosed,['continuity-discrepancy','technical-provider-failure']);
  assert.equal(diagnosed.findings[1].basis,'synthetic-attempt-evidence');
  assert.equal(diagnosed.findings[1].evidence.failureCode,'service-unavailable');
  for(const attemptId of ['uncertain-execution','uncertain-billing']){
   expectCategories(await review({attemptId}),['continuity-discrepancy','uncertain-execution-or-billing']);
  }
  expectCategories(await review({attemptId:'technical-uncertain-billing'}),
   ['continuity-discrepancy','technical-provider-failure','uncertain-execution-or-billing']);
  expectCategories(await review({attemptId:'unknown'}),['continuity-discrepancy','insufficient-evidence']);
  for(const attemptId of ['wrong-project','wrong-digest','tampered']){
   assert.equal((await post('reviewGenerationFailure',{...input,attemptId})).status,409);
  }
  assert.equal((await post('reviewGenerationFailure',{...input,attemptId:'technical',model:{provider,model:'another-model'}})).status,409);
  assert.equal((await post('reviewGenerationFailure',{...input,providerFailure:'service-unavailable'})).status,409);
  assert.equal((await post('reviewGenerationFailure',input,{actor:stranger})).status,403);
  assert.equal((await post('reviewGenerationFailure',input,{project:'another-film'})).status,403);
  assert.equal((await post('reviewGenerationFailure',input,{actor:null})).status,401);
  const observation={kind:'continuity-discrepancy',note:'Synthetic observation',familyId:family,versionId:anotherVersion};
  const observed=await review({observation});
  assert.equal(observed.findings[0].basis,'creator-reported');
  assert.equal(observed.findings[0].evidence.versionDigest,earlier.digest);
  console.log('GREEN GENERATION_DIAGNOSIS_PHYSICAL_TECHNICAL_CREATOR_EVIDENCE_AND_UNCERTAIN_OUTCOMES');

  assert.equal(diagnosed.capability.environment,'synthetic');
  assert.equal(diagnosed.capability.status,'qualified');
  assert.equal(diagnosed.capability.quality,'criterion-qualified');
  assert.equal((await review({qualityPriority:'audio-clarity'})).capability.quality,'criterion-unverified');
  for(const [model,status] of [['synthetic-documented-model','documented'],['synthetic-expired-qualification','documented'],
   ['synthetic-stale-model','stale'],['synthetic-new-model','unknown']]){
   assert.equal((await review({model:{provider,model}})).capability.status,status);
  }
  draft.output.width=641;
  const anotherPreparation=await prepare();
  const unsupported=await review({preparation:anotherPreparation});
  assert.equal(unsupported.capability.status,'unsupported');
  assert.ok(unsupported.findings.some(item=>item.category==='unsupported-provider-requirements'));
  const openScope=await review({preparation:anotherPreparation,model:{provider,model:'synthetic-unbounded-scope-model'}});
  assert.equal(openScope.capability.status,'unverified-profile');
  assert.ok(!openScope.findings.some(item=>item.category==='unsupported-provider-requirements'));
  assert.equal((await post('reviewGenerationFailure',{...input,attemptId:'technical'})).status,409,'changed technical draft expires the prior proof');
  assert.deepEqual(await attempts.find().sort({_id:1}).toArray(),immutable);
  assert.deepEqual(await snapshotMedia(media),beforeMedia);
  assert.deepEqual(await snapshotDb(),beforeDb);
  assert.equal(escaped,0);
  console.log('GREEN GENERATION_CAPABILITY_PHYSICAL_EXACT_PROFILE_DOCUMENTED_QUALIFIED_STALE_AND_UNKNOWN');
 }

 if(quotes){
  const draft={intent:'Synthetic intent',prompt:'Preserve the original synthetic prompt',sceneId:'scene-1',reference:null,
   requirements:{story:{value:'Synthetic story',notApplicable:false,decisionId:''},
    ...Object.fromEntries(['character','wardrobe','props','location','lighting','sceneContinuity']
     .map(key=>[key,{value:'',notApplicable:true,decisionId:''}]))},
   output:{kind:'image',width:640,height:480,durationMs:null}};
  const preflight=await ok('reviewGenerationPreparation',{impact:sourceRequest,draft});
  const preparation={impact:sourceRequest,draft,expectedPreparationDigest:preflight.preparationDigest};
  const quoteInput={preparation,market};
  const read=async addition=>{
   const result=await ok('reviewGenerationQuote',{...quoteInput,...addition});
   assert.deepEqual([result.generationAuthorized,result.reservationAuthorized,result.chargeAuthorized],[false,false,false]);
   return result;
  };
  const intact=await entitlement.findOne({principalId:owner});
  const balanced=await read();
  assert.equal(balanced.preference,'balanced');
  assert.equal(balanced.quote.model,balancedModel);
  assert.equal(balanced.quote.environment,'synthetic');
  assert.equal(balanced.quote.creditUnits,3);
  assert.equal(balanced.quote.creatorEquivalentMicros,'37035');
  assert.equal(balanced.quote.providerCosts.estimatedMicros,'13334');
  assert.equal(balanced.quote.providerCosts.reviewedUpperMicros,'16667');
  assert.equal(balanced.quote.providerCosts.enforceableMaximumMicros,null);
  assert.equal(balanced.quote.remainingCredits,6);
  assert.equal(balanced.quote.projectedRemainingCredits,3);
  assert.equal((await read({preference:'economy'})).quote.model,model);
  assert.equal((await read({preference:'quality'})).quote.model,qualityModel);
  assert.equal((await read({preference:'economy',qualityPriority:'visual-detail'})).quote.model,qualityModel);
  assert.equal((await read({preference:'manual',manualModel:{provider,model}})).quote.model,model);
  assert.equal((await read({preference:'manual',manualModel:{provider,model:'synthetic-no-tariff'}})).status,'no-qualified-tariff');
  assert.equal((await read({market:{...market,region:'another-region'}})).status,'no-qualified-tariff');
  const confirm={...quoteInput,reviewToken:balanced.reviewToken};
  assert.equal((await read({reviewToken:balanced.reviewToken})).reviewed,true);
  assert.equal((await read({reviewToken:balanced.reviewToken})).reviewed,true,'repeat remains read-only');
  assert.equal((await post('reviewGenerationQuote',{...confirm,reviewToken:'bad.'+'a'.repeat(64)})).status,409);
  assert.equal((await post('reviewGenerationQuote',{...confirm,sessionBinding:'0'.repeat(64)})).status,400);
  assert.equal((await post('reviewGenerationQuote',confirm,{actor:stranger})).status,403);
  assert.equal((await post('reviewGenerationQuote',confirm,{project:'another-film'})).status,403);
  assert.equal((await post('reviewGenerationQuote',confirm,{actor:'synthetic-rotated-owner-session'})).status,409);
  sessionActive=false;
  try{assert.equal((await post('reviewGenerationQuote',confirm)).status,401);}finally{sessionActive=true;}
  let authChecks=0;
  beforeResultAuthentication=()=>{if(++authChecks===2)sessionActive=false;};
  try{assert.equal((await post('reviewGenerationQuote',confirm)).status,403);}
  finally{sessionActive=true;beforeResultAuthentication=null;}
  assert.equal(authChecks,2);
  assert.equal((await post('reviewGenerationQuote',{...confirm,preparation:{...preparation,draft:{...draft,prompt:'different'}}})).status,409);
  quoteTime+=300000;
  try{assert.equal((await post('reviewGenerationQuote',confirm)).status,409);}finally{quoteTime=now().getTime();}
  catalogue=createMediaTariffRegistry({records:tariffRows.map(row=>row.model===balancedModel?rate(balancedModel,3,'20010'):row)});
  assert.equal((await post('reviewGenerationQuote',confirm)).status,409);
  catalogue=createMediaTariffRegistry({records:tariffRows.filter(row=>row.model!==balancedModel)});
  assert.notEqual((await read()).quote.model,balancedModel);
  assert.equal((await post('reviewGenerationQuote',confirm)).status,409,'confirm must never substitute another eligible model');
  catalogue=createMediaTariffRegistry({records:tariffRows.map(row=>({...row,provenance:{...row.provenance,expiresAt:'2030-02-01T00:00:00.000Z'}}))});
  assert.equal((await read()).status,'no-qualified-tariff');
  catalogue=createMediaTariffRegistry({records:tariffRows.map(row=>({...row,components:{...row.components,
   input:{...row.components.input,expectedUnits:2,maximumUnits:5}}}))});
  assert.equal((await read()).status,'no-qualified-tariff','the full structured draft does not fit the reviewed input quantities');
  const capRate=micros=>({...tariffRows[0],components:{...tariffRows[0].components,
   request:{unit:'request',micros,perUnits:1},input:null}});
  catalogue=createMediaTariffRegistry({records:[capRate('1000000')]});
  assert.equal((await read()).quote.providerCosts.reviewedUpperMicros,'1000000');
  catalogue=createMediaTariffRegistry({records:[capRate('1000001')]});
  assert.equal((await read()).status,'no-qualified-tariff');
  catalogue=createMediaTariffRegistry({records:tariffRows});
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({headless:true,executablePath:process.env.STUDIO_BROWSER_EXECUTABLE||'/usr/bin/chromium'});
  try{
   const page=await browser.newPage();
   await page.clock.setFixedTime(new Date(quoteTime));
   await page.goto(base+'/synthetic-quote-workbench');
   await page.getByLabel('Asset family',{exact:true}).fill(family);
   const impact=page.getByRole('region',{name:'Regeneration impact review'});
   await impact.getByRole('button',{name:'Review regeneration impact'}).click();
   await impact.getByText('Selected source version: '+versionId,{exact:true}).waitFor();
   const prep=page.getByRole('region',{name:'Generation preparation'});
   const prepare=()=>prep.getByRole('button',{name:'Review preparation'}).click();
   await prepare();
   await prep.getByRole('button',{name:'Mark findings reviewed'}).waitFor();
   await prep.getByLabel('Saved scene',{exact:true}).selectOption('scene-1');
   for(const [label,value] of [['Creator intent',draft.intent],['Generation prompt',draft.prompt],['Story beat','Synthetic story'],
    ['Output width in pixels','640'],['Output height in pixels','480']]){
    await prep.getByLabel(label,{exact:true}).fill(value);
   }
   for(const label of ['Character identity','Wardrobe','Props','Location','Lighting','Scene continuity']){
    await prep.getByLabel(label+' not applicable',{exact:true}).check();
   }
   await prep.getByLabel('Output kind',{exact:true}).selectOption('image');
   await prepare();
   await prep.getByText('No missing or conflicting structured requirements were detected.',{exact:true}).waitFor();
   const panel=page.getByRole('region',{name:'Generation quote review'});
   await panel.getByLabel('Billing region',{exact:true}).fill(market.region);
   await panel.getByLabel('Service tier',{exact:true}).fill(market.serviceTier);
   const calculate=()=>panel.getByRole('button',{name:'Check model and quote',exact:true}).click();
   const approval=panel.getByRole('button',{name:'Confirm review of this exact quote',exact:true});
   await calculate();
   await panel.getByRole('heading',{name:provider+' / '+balancedModel,exact:true}).waitFor();
   await panel.getByText('3 creator credits · monetary equivalent USD 0.037035',{exact:true}).waitFor();
   await panel.getByText('Available credits 6 · after proposed cost 3',{exact:true}).waitFor();
   await panel.getByText('Synthetic tariff and capability evidence.',{exact:true}).waitFor();
   await approval.click();
   await panel.getByText('Exact quote reviewed. No credits were held or spent.',{exact:true}).waitFor();
   await calculate();
   await approval.waitFor();
   catalogue=createMediaTariffRegistry({records:tariffRows.map(row=>row.model===balancedModel?rate(balancedModel,3,'20011'):row)});
   try{
    await approval.click();
    await panel.getByText('Quote review was denied. Recheck the current preparation, model, and price.',{exact:true}).waitFor();
    assert.equal(await approval.count(),0);
   }finally{catalogue=createMediaTariffRegistry({records:tariffRows});}
   await calculate();
   await approval.waitFor();
   assert.equal(await prep.getByLabel('Generation prompt',{exact:true}).inputValue(),draft.prompt);
   await prep.getByLabel('Generation prompt',{exact:true}).fill('Explicit synthetic edit');
   assert.equal(await approval.count(),0);
   console.log('GREEN GENERATION_QUOTE_CHROMIUM_EXACT_REVIEW_DENIES_NEW_TARIFF_AND_RETIRES_EDITED_DRAFT');
  }finally{await browser.close();}
  if(budgeting)await verifyPhysicalBudget({ok,post,owner,foreign:stranger,project:film,rotate:'synthetic-rotated-owner-session',
   async expireSessionAtCommit(body){
    let authChecks=0;
    beforeResultAuthentication=()=>{if(++authChecks===3)sessionActive=false;};
    try{const result=await post('approveProductionBudget',body);assert.equal(authChecks,3);return result.status;}
    finally{sessionActive=true;beforeResultAuthentication=null;}
   },
   closeSession:closed=>{sessionActive=!closed;},makeQuote:async sceneId=>{
    const inputDraft={...draft,sceneId};
    const basePrep=await ok('reviewGenerationPreparation',{impact:sourceRequest,draft:inputDraft});
    const request={preparation:{impact:sourceRequest,draft:inputDraft,expectedPreparationDigest:basePrep.preparationDigest},market};
    const result=await ok('reviewGenerationQuote',request);
    return {request,pin:result.planningQuote.pin};
   },changeTariff(){
    const previous=catalogue;
    catalogue=createMediaTariffRegistry({records:tariffRows.map(row=>row.model===balancedModel?rate(balancedModel,3,'20099'):row)});
    return ()=>{catalogue=previous;};
   },expireQuote(){
    const previous=quoteTime;quoteTime+=300000;
    return ()=>{quoteTime=previous;};
   },async changeBalance(){
    const prior=await entitlement.findOne({principalId:owner});
    await entitlement.updateOne({_id:prior._id},{$set:{remainingUnits:5,entitlementRevision:2}});
    return ()=>entitlement.replaceOne({_id:prior._id},prior);
   },async observe(){
    const project=await projects.findOne({_id:film});
    return {creatorState:project.state,creativeRevision:project.revision,balance:await entitlement.findOne({principalId:owner}),
     reservations:await reservations.countDocuments(),media:await snapshotMedia(media),collections:await snapshotDb(),escaped};
   },async restart(){
    const port=server.address().port;
    await new Promise(resolve=>server.close(resolve));
    await binding.stop();
    await startFixture(port);
   },async openBrowser({afterRestart=false}={}){
    const witness=await chromium.launch({headless:true,executablePath:process.env.STUDIO_BROWSER_EXECUTABLE||'/usr/bin/chromium'});
    try{
     const page=await witness.newPage();
     await page.clock.setFixedTime(new Date(quoteTime));
     await page.goto(base+'/synthetic-quote-workbench');
     const budget=page.getByRole('region',{name:'Film budget'});
     if(afterRestart){
      await budget.getByText('Approved revision 3',{exact:true}).waitFor();
      await budget.getByText('Incomplete forecast · 0 of 3 outputs have current quotes.',{exact:true}).waitFor();
      assert.equal(await budget.getByRole('button',{name:'Approve planning budget',exact:true}).count(),0);
      return;
     }
     const visible=async()=>{
      await budget.getByText('Approved revision 1',{exact:true}).waitFor();
      await budget.getByText('Credit shortfall 5',{exact:true}).waitFor();
      const exact='11 creator credits · USD 0.124994 creator equivalent · USD 0.045003 provider estimate · USD 0.056252 modeled provider upper estimate';
      await budget.getByText('Complete forecast · '+exact,{exact:true}).waitFor();
      const dawn=budget.getByRole('region',{name:'Scene budget Synthetic scene at dawn'});
      await dawn.getByText(/^Known scene subtotal · 6 creator credits/).waitFor();
     };
     await visible();
     await page.reload();
     await visible();
     const approveBudget=panel=>panel.getByRole('button',{name:'Approve planning budget',exact:true});
     catalogue=createMediaTariffRegistry({records:tariffRows.map(row=>row.model===balancedModel?rate(balancedModel,3,'20099'):row)});
     try{
      await approveBudget(budget).click();
      await budget.getByText(/^Approval could not be confirmed\./).waitFor();
      await budget.getByRole('button',{name:'Reload and review changes',exact:true}).click();
      await budget.getByText(/^First frame · Model or price changed/).waitFor();
      await budget.getByText('Approved revision 1',{exact:true}).waitFor();
      assert.equal(await approveBudget(budget).count(),0);
     }finally{catalogue=createMediaTariffRegistry({records:tariffRows});}
     await budget.getByRole('button',{name:'Review proposed budget',exact:true}).click();
     await approveBudget(budget).waitFor();
     console.log('GREEN PRODUCTION_BUDGET_CHROMIUM_REQUOTES_CHANGED_PRICE_WITHOUT_OVERWRITING_HISTORY');
     const endpoint=base+'/production/'+film+'/approveProductionBudget';
     let intercepted=0;
     let savedDecision;
     await page.route(endpoint,async route=>{
      if(route.request().method()!=='POST')return route.continue();
      intercepted++;
      const {decisionId}=route.request().postDataJSON();
      if(intercepted===1){
       savedDecision=decisionId;
       const response=await route.fetch();
       assert.equal(response.status(),200);
       await route.abort('connectionreset');
      }else{
       assert.equal(decisionId,savedDecision);
       await route.continue();
      }
     });
     try{
      await budget.getByRole('button',{name:'Approve planning budget',exact:true}).click();
      await budget.getByText(/^Approval could not be confirmed\./).waitFor();
      await budget.getByRole('button',{name:'Retry same budget approval',exact:true}).click();
      await budget.getByText('Approved revision 2',{exact:true}).waitFor();
      assert.equal(intercepted,2);
      assert.equal((await projects.findOne({_id:film})).productionBudget.history.length,2);
     }finally{await page.unroute(endpoint);}
     console.log('GREEN PRODUCTION_BUDGET_CHROMIUM_EXACT_SCENE_FILM_TOTALS_AND_RELOAD');
     console.log('GREEN PRODUCTION_BUDGET_CHROMIUM_LOST_ACK_RETRIES_ONE_APPROVAL');
     const competitor=await witness.newPage();
     await competitor.clock.setFixedTime(new Date(quoteTime));
     await competitor.goto(base+'/synthetic-quote-workbench');
     const competing=competitor.getByRole('region',{name:'Film budget'});
     await competing.getByText('Approved revision 2',{exact:true}).waitFor();
     await approveBudget(competing).waitFor();
     await approveBudget(budget).click();
     await budget.getByText('Approved revision 3',{exact:true}).waitFor();
     await approveBudget(competing).click();
     await competing.getByText(/^Approval could not be confirmed\./).waitFor();
     assert.equal((await projects.findOne({_id:film})).productionBudget.history.length,3);
     await competing.getByRole('button',{name:'Reload and review changes',exact:true}).click();
     await competing.getByText('Approved revision 3',{exact:true}).waitFor();
     await competitor.close();
     console.log('GREEN PRODUCTION_BUDGET_CHROMIUM_COMPETING_TABS_KEEP_THE_WINNING_REVISION');
    }finally{await witness.close();}
   }});
  assert.deepEqual(await entitlement.findOne({principalId:owner}),intact);
  await entitlement.updateOne({_id:intact._id},{$set:{remainingUnits:1,entitlementRevision:2}});
  try{
   const insufficient=await read();
   assert.equal(insufficient.status,'insufficient-balance');
   assert.equal(insufficient.reviewToken,null);
   assert.equal((await post('reviewGenerationQuote',confirm)).status,409);
  }finally{await entitlement.replaceOne({_id:intact._id},intact);}
  assert.deepEqual(await entitlement.findOne({principalId:owner}),intact);
  assert.equal(await reservations.countDocuments(),0);
  assert.deepEqual(await snapshotMedia(media),beforeMedia);
  assert.deepEqual(await snapshotDb(),beforeDb);
  assert.equal(escaped,0);
  console.log('GREEN GENERATION_TARIFF_PHYSICAL_EXACT_COST_ALL_PREFERENCES_AND_QUOTE_REVIEW');
  console.log('GREEN GENERATION_QUOTE_PHYSICAL_FORGERY_STALENESS_BALANCE_SESSION_AND_ZERO_RESERVATIONS');
 }

 versionReadBarrier=()=>ok('selectVersion',{familyId:family,versionId:anotherVersion,expectedRevision:1});
 assert.equal((await post('analyzeRegeneration',request)).status,409);
 assert.equal((await ok('readSelection',{familyId:family})).versionId,anotherVersion);
 await ok('selectVersion',{familyId:family,versionId,expectedRevision:2});
 const current={...request,expectedSelectionRevision:3};
 versionReadBarrier=()=>ok('withdrawApproval',{expectedRevision:1});
 assert.equal((await post('analyzeRegeneration',current)).status,409);
 const afterWithdrawal=await ok('analyzeRegeneration',{...current,expectedApprovalRevision:2});
 assert.equal(afterWithdrawal.approval.cutId,null);
 assert.deepEqual(afterWithdrawal.approval.sourceSegments,[]);
 assert.notEqual(afterWithdrawal.analysisDigest,analysis.analysisDigest);
 assert.equal((await post('checkRegenerationSource',{...current,expectedApprovalRevision:2,
  expectedAnalysisDigest:analysis.analysisDigest})).status,409);
 console.log('GREEN REGENERATION_PHYSICAL_STALE_SELECTION_AND_CONCURRENT_APPROVAL_WITHDRAWAL_DENIED');

 const assets=collections[CREATIVE_ASSET_COLLECTIONS.assets];
 const findAsset=assets.findOne.bind(assets);
 let sourceReads=0;
 assets.findOne=async(...args)=>{
  const row=await findAsset(...args);
  if(args[0]?.assetId===chosen.assetId&&++sourceReads===2){
   await ok('approveCut',{cutId:cut.cutId,cutDigest:cut.cutDigest,expectedRevision:2});
  }
  return row;
 };
 assert.equal((await post('checkRegenerationSource',{...current,expectedApprovalRevision:2,
  expectedAnalysisDigest:afterWithdrawal.analysisDigest})).status,409);
 assert.equal(sourceReads,2);
 assets.findOne=findAsset;
 const approvedAgain=await ok('analyzeRegeneration',{...current,expectedApprovalRevision:3});
 assert.equal(approvedAgain.approval.cutDigest,cut.cutDigest);
 console.log('GREEN REGENERATION_PHYSICAL_SOURCE_CHECK_REVALIDATES_APPROVAL_AFTER_STORAGE_READ');

 let requestAuths=0;
 beforeResultAuthentication=()=>{if(++requestAuths===2)sessionActive=false;};
 assert.equal((await post('analyzeRegeneration',{...current,expectedApprovalRevision:3})).status,403);
 assert.equal(requestAuths,2);
 requestAuths=0;
 sessionActive=true;
 assert.equal((await post('checkRegenerationSource',{...current,expectedApprovalRevision:3,
  expectedAnalysisDigest:approvedAgain.analysisDigest})).status,403);
 assert.equal(requestAuths,2);
 assert.equal(escaped,0);
 assert.deepEqual(await snapshotMedia(media),beforeMedia);
 console.log('GREEN REGENERATION_PHYSICAL_SESSION_REVOKED_BEFORE_DISCLOSURE_DENIED');
 if(sceneReviews){
  sessionActive=true;
  beforeResultAuthentication=null;
  const snapshotSpend=async()=>({
   entitlement:await entitlement.findOne({principalId:owner}),
   reservations:await reservations.find().sort({_id:1}).toArray(),
   escaped,
  });
  await verifySceneRevision({root,base,media,owner,film,family,post,ok,snapshotDb,snapshotSpend,snapshotMedia:()=>snapshotMedia(media)});
 }

}finally{
 globalThis.fetch=originalFetch;
 if(server)await new Promise(resolve=>server.close(resolve));
 if(binding)await binding.stop();
 await client.close();
 if(child.exitCode===null)child.kill('SIGTERM');
 await exited;
 await rm(root,{force:true,recursive:true});
}
