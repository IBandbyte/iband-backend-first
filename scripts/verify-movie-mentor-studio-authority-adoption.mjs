import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import mongoose from 'mongoose';
import {createMovieMentorStudioAuthority} from '../ai/studio-authority/MovieMentorStudioAuthority.mjs';
const uri=process.env.MOVIE_MENTOR_ISOLATED_MONGO_URI;
assert.ok(uri&&/^mongodb:\/\/(127\.0\.0\.1|localhost):/.test(uri),'isolated loopback Mongo required');
process.env.MONGO_URI=uri;
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const issuer='https://studio-verifier.example',audience='studio-verifier',party='https://creator-verifier.example';
const env={MOVIE_MENTOR_CLERK_JWT_KEY:publicKey,MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON:JSON.stringify([party]),MOVIE_MENTOR_CLERK_ISSUER:issuer,MOVIE_MENTOR_AUDIENCE:audience};
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const now=Math.floor(Date.now()/1000);
function token(sub,extra={}){const raw=b64({alg:'RS256',typ:'JWT',cat:'cl_B7d4PD111AAA'})+'.'+b64({sub,iss:issuer,aud:audience,azp:party,sid:'session-'+sub,iat:now,nbf:now-1,exp:now+600,...extra});return raw+'.'+sign('RSA-SHA256',Buffer.from(raw),privateKey).toString('base64url')}
await mongoose.connect(uri);
try{
 await assert.rejects(()=>createMovieMentorStudioAuthority({env:{}}),/authentication-unavailable/);
 const a=await createMovieMentorStudioAuthority({env});
 const owner=token('owner'),foreign=token('foreign');
 assert.equal(await a.authenticateOwner(owner),'owner');
 for(const bad of [null,'bad',owner+'x',token('owner',{iss:'wrong'}),token('owner',{aud:'wrong'}),token('owner',{exp:now-1})]){
  assert.equal(await a.authenticateOwner(bad),null);
  assert.equal((await a.vault.create({token:bad})).ok,false);
 }
 assert.equal(await a.provenance.states.countDocuments(),0);
 console.log('GREEN APPLICATION_STUDIO_REAL_CLERK_VERIFIER_INVALID_CREDENTIAL_DENIAL');
 const [v,w]=await Promise.all([a.vault.create({token:owner}),a.vault.create({token:owner})]);
 assert.equal(v.ok,true);assert.equal(w.ok,true);assert.equal(v.vaultId,w.vaultId);
 const projectId=v.vaultId;
 assert.equal((await a.selection.read({token:foreign,projectId})).ok,false);
 assert.equal((await a.vault.resolve({token:foreign})).ok,false);
 assert.equal(await a.provenance.ledger.countDocuments({projectId}),1);
 const b=await createMovieMentorStudioAuthority({env});
 assert.equal((await b.vault.resolve({token:owner})).vaultId,projectId);
 console.log('GREEN APPLICATION_STUDIO_DURABLE_OWNER_VAULT_CREATE_ONCE_AND_FOREIGN_DENIAL');
 const content={activeProjectId:null,projects:[]};
 assert.equal((await a.provenance.append({token:foreign,projectId,operationId:'foreign',expectedRevision:1,content})).ok,false);
 assert.equal((await a.provenance.append({token:owner,projectId,operationId:'publish',expectedRevision:1,content})).ok,true);
 assert.equal((await a.provenance.states.findOne({projectId})).revision,2);
 assert.equal(await a.provenance.ledger.countDocuments({projectId}),2);
 const grant=await a.provenance.issue({token:owner,projectId,revision:2});assert.ok(grant.grantId);
 assert.equal((await a.gate.admit({token:foreign,projectId,grantId:grant.grantId,operationId:'foreign',revision:2})).acquired,false);
 const admitted=await a.gate.admit({token:owner,projectId,grantId:grant.grantId,operationId:'admit',revision:2});
 assert.equal(admitted.acquired,true);
 assert.equal(await a.gate.readAdmission({token:foreign,projectId,operationId:'admit',fence:admitted.fence}),null);
 assert.equal((await b.gate.readAdmission({token:owner,projectId,operationId:'admit',fence:admitted.fence})).fence,admitted.fence);
 assert.equal((await a.gate.admit({token:owner,projectId,grantId:grant.grantId,operationId:'duplicate',revision:2})).acquired,false);
 console.log('GREEN APPLICATION_STUDIO_TRANSACTIONAL_PROVENANCE_AND_FENCED_ADMISSION');
 assert.equal((await a.registration.register({token:owner,projectId:'movie-project-unowned'})).ok,false);
 console.log('GREEN APPLICATION_STUDIO_UNOWNED_NATIVE_REGISTRATION_DENIED');
 assert.equal((await a.vault.revoke({token:owner})).ok,true);
 assert.equal((await b.vault.resolve({token:owner})).ok,false);
 assert.equal(await b.gate.readAdmission({token:owner,projectId,operationId:'admit',fence:admitted.fence}),null);
 console.log('GREEN APPLICATION_STUDIO_DURABLE_REVOCATION');
 // Independent authenticated owner for the canonical film lifecycle.
 const creator=token('film-owner'),other=token('other-owner');
 const vault=await a.vault.create({token:creator});assert.equal(vault.ok,true);
 const filmA='movie-project-11111111-1111-4111-8111-111111111111',filmB='movie-project-22222222-2222-4222-8222-222222222222';
 const identity={domain:'iband.movie-mentor.project',schema:1,issuance:'secure-web-crypto',legacy:false};
 const create=projectId=>a.establishAndRegister({token:creator,projectId,identity});
 const first=await create(filmA);assert.equal(first.ok,true);assert.equal(first.replayed,false);
 const repeat=await create(filmA);assert.equal(repeat.ok,true);assert.equal(repeat.replayed,true);
 const second=await create(filmB);assert.equal(second.ok,true);
 const db=mongoose.connection.db;
 for(const id of [filmA,filmB]){
  assert.equal(await db.collection('movie_mentor_project_ownership').countDocuments({projectId:id,ownerPrincipalId:'film-owner'}),1);
  assert.equal(await db.collection('movie_mentor_creator_state').countDocuments({projectId:id,revision:0}),1);
  assert.equal(await a.provenance.ledger.countDocuments({projectId:id,operationId:'native-genesis'}),1);
  assert.equal((await a.provenance.states.findOne({projectId:id})).strictCanonicalConversation,true);
  assert.deepEqual((await db.collection('projects').findOne({_id:id})).state.conversationMessages,[]);
 }
 console.log('GREEN APPLICATION_STUDIO_CANONICAL_TWO_FILM_GENESIS_AND_REPLAY');
 assert.equal((await a.vault.create({token:other})).ok,true);
 assert.equal((await a.establishAndRegister({token:other,projectId:filmA,identity})).ok,false);
 assert.equal((await a.registration.register({token:other,projectId:filmB})).ok,false);
 const selection=await a.selection.read({token:creator,projectId:vault.vaultId});
 assert.equal((await a.selection.select({token:creator,projectId:vault.vaultId,operationId:'film-a',expectedRevision:selection.revision,nextActiveProjectId:filmA})).ok,true);
 const next=await a.selection.read({token:creator,projectId:vault.vaultId});
 assert.equal((await a.selection.select({token:creator,projectId:vault.vaultId,operationId:'film-b',expectedRevision:next.revision,nextActiveProjectId:filmB})).ok,true);
 const fresh=await createMovieMentorStudioAuthority({env});
 assert.equal((await fresh.selection.read({token:creator,projectId:vault.vaultId})).activeProjectId,filmB);
 assert.equal((await fresh.selection.read({token:other,projectId:vault.vaultId})).ok,false);
 console.log('GREEN APPLICATION_STUDIO_TWO_FILM_SERVER_SELECTION_AND_FRESH_AUTHORITY_READBACK');
}finally{await mongoose.disconnect()}
