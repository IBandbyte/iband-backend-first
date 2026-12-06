import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
  enqueueMovieMentorDurableStateSync, flushMovieMentorDurableStateSync,
  installCreatorMemoryDurableSyncBridge, listOwnedMovieMentorProjects,
  recoverMovieMentorCreatorState, syncMovieMentorDurableState,
} from '../frontend/src/components/studio/mentor/MovieMentorDurableStateSync.js';

const app=await readFile(new URL('../frontend/src/App.jsx',import.meta.url),'utf8');
assert.deepEqual([...app.matchAll(/\bpath="([^"]+)"/g)].map(m=>m[1]),
  ['/','/artists','/artists/:id','/submit','/studio']);
assert.match(app,/path="\/studio"\s+element=\{<StudioRouteAuthorityShell createSession=\{createSession\}/);
assert.doesNotMatch(app,/\bCreatorWorkspace\b|\bMovieMentorDurableStateSync\b/);
assert.equal(installCreatorMemoryDurableSyncBridge(),false);
const denies=error=>error?.code==='MOVIE_MENTOR_DURABLE_SYNC_WRITE_AUTHORITY_REQUIRED';
let io=0;
const noIO=()=>{io++;throw Error('Legacy write attempted external I/O');};
const options={projectId:'fixture-film',memoryState:{},getAuthToken:async()=> 'fixture-token',
  storage:{getItem:()=>null,setItem:noIO},fetchImpl:noIO};
await assert.rejects(syncMovieMentorDurableState(options),denies);
assert.equal(enqueueMovieMentorDurableStateSync(options),null);
await flushMovieMentorDurableStateSync(options);
assert.equal(io,0);
const observed=[];
const fetchImpl=async(url,init)=>{
  observed.push([url,init]);
  return {ok:true,json:async()=>url.endsWith('/owned')
    ?{success:true,projects:[]}
    :{success:true,state:{projectId:'fixture-film',revision:1,creatorStateGeneration:1,conversationMessages:[],sessionHandoffs:[]}}};
};
await listOwnedMovieMentorProjects({fetchImpl,getAuthToken:options.getAuthToken});
await recoverMovieMentorCreatorState({...options,fetchImpl});
assert.deepEqual(observed.map(([url,init])=>[new URL(url,'http://127.0.0.1').pathname,init.method,init.headers.Authorization]),[
  ['/api/movie-mentor/projects/owned','GET','Bearer fixture-token'],
  ['/api/movie-mentor/state/recovery/fixture-film','GET','Bearer fixture-token'],
]);
console.log('GREEN STUDIO_LEGACY_BROWSER_WRITE_DENIED_AND_AUTHENTICATED_READS_ONLY');
