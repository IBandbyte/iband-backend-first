import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import mongoose from 'mongoose';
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
const child=spawn(mongo,['--bind_ip','127.0.0.1','--port',String(databasePort),'--dbpath',dbRoot,
 '--wiredTigerCacheSizeGB','0.25','--wiredTigerEngineConfigString','log=(file_max=10MB)'],{stdio:'ignore'});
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
 const db=client.db();
 await prepareCreativeAssetBrowserCollections(db);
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
 const boundDb={collection:name=>collections[name]};
 const app=express();
 binding=prepareMovieMentorCreativeAssetIngress({app,connection:{readyState:1,db:boundDb,getClient:()=>client},
  env:{MOVIE_MENTOR_CREATIVE_ASSETS_ENABLED:'true',MOVIE_MENTOR_CREATIVE_MEDIA_ROOT:media}});
 await binding.start({async authenticateOwner(syntheticIdentity){
  if(beforeResultAuthentication)await beforeResultAuthentication();
  return sessionActive&&[owner,stranger].includes(syntheticIdentity)?syntheticIdentity:null;
 },authorizeCreativeAssetProject(actor,project){return actor===owner&&project===film;}});
 server=app.listen(0,'127.0.0.1');
 await once(server,'listening');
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
}finally{
 globalThis.fetch=originalFetch;
 if(server)await new Promise(resolve=>server.close(resolve));
 if(binding)await binding.stop();
 await client.close();
 if(child.exitCode===null)child.kill('SIGTERM');
 await exited;
 await rm(root,{force:true,recursive:true});
}
