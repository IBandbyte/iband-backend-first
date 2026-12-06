import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildRequestDigest} from '../ai/MovieMentorTurnRuntime.js';
import {createStudioCanonicalPublication} from '../ai/studio-authority/MovieMentorStudioCanonicalPublication.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const projectId = 'film', ownerId = 'owner', selectionVaultId = 'vault';
const creatorTurnId = 'turn', creatorText = 'Keep this draft';
const requestDigest = buildRequestDigest({creatorMessage:creatorText,projectId,options:{}});
const input = {token:'credential',projectId,selectionVaultId};
const matches = (row, query) => Object.entries(query).every(([path,value]) =>
 path.split('.').reduce((object,key) => object?.[key],row) === value);
function collection(rows = []) {
 return {
  async createIndex(){},
  async findOne(query){return rows.find(row => matches(row,query)) ?? null;},
  find(query){return {sort:() => ({toArray:async () => rows.filter(row => matches(row,query))})};},
  async updateOne(query, update){
   const row = rows.find(row => matches(row,query));
   if(!row)return {modifiedCount:0};
   Object.assign(row,update.$set);
   for(const key of Object.keys(update.$unset ?? {}))delete row[key];
   for(const [key,value] of Object.entries(update.$inc ?? {}))row[key] = (row[key] ?? 0) + value;
   return {modifiedCount:1};
  }
 };
}
function fixture({phase = 'aborted', reservationChange = {}, present = true} = {}) {
 const content = {scenes:[{id:'scene',text:'Keep this scene'}],conversationMessages:[
  {id:'prior',role:'creator',text:'Prior creator'},
  {id:'mentor-prior',role:'mentor',text:'Prior mentor'}
 ]};
 const outbox = [{id:'existing'}];
 const state = {content,durablePublicationOutbox:outbox};
 const selection = {content:{activeProjectId:projectId},durablePublicationOutbox:outbox};
 const canonical = {_id:projectId,projectId,ownerId,revoked:false,revision:4,ownershipRevision:1,
  state,activeWriterFence:'fence',activeAdoptionGrant:'grant',nativeExecutionBoundWriterFence:'fence',strictCanonicalConversation:true};
 const vault = {_id:selectionVaultId,projectId:selectionVaultId,ownerId,revoked:false,revision:2,ownershipRevision:1,state:selection};
 const admission = {_id:'admission',ownerId,projectId,fence:'fence',grantId:'grant',operationId:'op',
  ownershipRevision:1,revision:4,status:'admitted',stateDigest:digest(state)};
 const binding = {ownerId,projectId,selectionVaultId,creatorTurnId,creatorText,operationId:'op:turn',fence:'fence',expectedRevision:4,requestDigest};
 const row = {domain:'iband.movie-mentor.inference-execution-store',schema:6,providerCallsClaimed:0,providerCalls:[],
  abortReason:'unclaimed-reservation-released',principalId:ownerId,projectId,creatorTurnId,requestDigest,phase,executionId:'execution',reservationId:'reservation'};
 const ledger = [canonical,vault].map(entry => ({projectId:entry.projectId,ownerId,ownershipRevision:1,
  entry:outbox[0],stateDigest:digest(entry.state),fullOutboxDigest:digest(outbox)}));
 const collections = {
  native_execution_initiation_bindings:collection([binding]),
  studio_conversation_receipts:collection(),
  movie_mentor_inference_execution:collection(present ? [row] : []),
  movie_mentor_project_ownership:collection([{projectId,ownerPrincipalId:ownerId,ownershipRevision:1,status:'active'}]),
  movie_mentor_inference_spend_reservation:collection([{
   domain:'iband.movie-mentor.inference-spend',schema:1,reservationId:'reservation',principalId:ownerId,projectId,
   operation:'movie-mentor-turn',status:'released',units:1,settlementReason:'execution-aborted-before-provider-claim',...reservationChange
  }])
 };
 let releases = 0;
 const deps = {
  client:{startSession:() => ({withTransaction:async work => work(),endSession:async () => {}})},
  db:{collection:name => collections[name]},
  gate:{authenticateOwner:async token => token === input.token ? ownerId : null,
   states:collection([canonical,vault]),admissions:collection([admission]),ledger:collection(ledger)},
  projects:collection([{_id:projectId,ownerId,revision:4,state:content}]),
  ownershipAuthority:{authorizeProject:async () => ({authorized:true,ownershipRevision:1})}
 };
 const authorities = {
  execution:{readCanonicalResult:async () => assert.fail('unsettled turn must not read a canonical result')},
  accounting:{reconcile:async () => assert.fail('unsettled turn must not consume credit'),
   releaseUnclaimed:async () => {releases++;assert.fail('recovery must never release accounting');}}
 };
 return {deps,authorities,canonical,vault,admission,releases:() => releases};
}
for(const scenario of [{present:false},{phase:'active'},{phase:'quarantined'},{reservationChange:{status:'reserved'}},
 {reservationChange:{reservationId:'different'}},{reservationChange:{settlementReason:'different'}}]){
 const f = fixture(scenario);
 const authority = (await createStudioCanonicalPublication(f.deps)).strictAuthority(f.authorities);
 assert.deepEqual(await authority.recover(input),{ok:false,reason:'unsettled-writer-held'});
 assert.equal(f.canonical.activeWriterFence,'fence');
 assert.equal(f.admission.status,'admitted');
 assert.equal(f.releases(),0);
}
const f = fixture();
const originalState = structuredClone(f.canonical.state);
const originalSelection = structuredClone(f.vault.state);
const authority = (await createStudioCanonicalPublication(f.deps)).strictAuthority(f.authorities);
assert.equal((await authority.recover({...input,token:'different'})).ok,false);
assert.equal(f.releases(),0);
assert.equal((await authority.cancel({...input,expectedRevision:4,expectedSelectionRevision:2,confirmCancellation:true,
 terminalResolution:{outcome:'aborted'}})).ok,false);
assert.equal(f.canonical.activeWriterFence,'fence');
const resolution = await authority.recover(input);
assert.deepEqual(resolution,{ok:true,projectId,recovered:false,terminalResolution:{
 outcome:'aborted',projectId,revision:4,operationId:'op:turn',creatorTurnId,creatorText
}});
assert.deepEqual(await authority.recover(input),resolution);
assert.equal(f.releases(),0);
assert.equal(f.admission.status,'retired');
assert.equal(f.canonical.activeWriterFence,undefined);
assert.equal(f.canonical.activeAdoptionGrant,undefined);
assert.equal(f.canonical.nativeExecutionBoundWriterFence,undefined);
assert.equal(f.canonical.revision,4);
assert.equal(f.vault.revision,2);
assert.deepEqual(f.canonical.state,originalState);
assert.deepEqual(f.vault.state,originalSelection);
console.log('GREEN STUDIO_TERMINAL_ABORT_RECOVERY preserves draft, selection, conversation and revision');
