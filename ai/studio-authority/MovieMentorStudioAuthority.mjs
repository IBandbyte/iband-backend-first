import mongoose from 'mongoose';
import {createStudioCanonicalPublication} from './MovieMentorStudioCanonicalPublication.mjs';
import {createMovieMentorProductionInferenceExecutionComposition,isMovieMentorProductionInferenceExecutionOwnerProof} from '../MovieMentorProductionInferenceExecutionComposition.js';
import {createMovieMentorProductionInferenceSettlementComposition,isMovieMentorProductionInferenceSettlementOwnerProof} from '../MovieMentorProductionInferenceSettlementComposition.js';
import {createMovieMentorNativeProjectCreationAuthority} from '../MovieMentorNativeProjectCreationAuthority.js';
import {createMovieMentorCreatorStateAtomicComposition} from '../MovieMentorCreatorStateAtomicComposition.js';
import {CREATOR_STATE_COLLECTION,CREATOR_STATE_OPERATION_COLLECTION} from '../MovieMentorCreatorStateAtomicReadiness.js';
import {deriveMovieMentorPrincipal} from '../MovieMentorDeterministicPrincipalAdapter.js';
import {createMovieMentorProductionAuthenticationComposition,isMovieMentorProductionAuthenticationOwnerProof} from '../MovieMentorProductionAuthenticationComposition.js';
import {createMovieMentorCanonicalAtomicMongoConnection} from '../MovieMentorCreatorStateCanonicalMongoConnection.js';
import {createMovieMentorProjectOwnershipAuthority} from '../MovieMentorProjectOwnershipRegistry.js';
import {createProvenanceAuthority} from './isolated-server-publication-provenance.mjs';
import {createWritableAdmissionGate} from './isolated-writable-admission-gate.mjs';
import {createServerProjectSelectionAuthority} from './isolated-server-original-red-project-selection.mjs';
import {createStudioOwnerVaultAuthority} from './isolated-studio-owner-vault-authority.mjs';
import {createNativeFilmRegistration} from './isolated-native-film-registration.mjs';
import {createStudioVaultExpressRouter} from './isolated-studio-vault-express-router.mjs';

// Explicit initialization only. No production mount or connection side effect.
export async function createMovieMentorStudioAuthority({connection=mongoose.connection,env=process.env}={}){
 const auth=createMovieMentorProductionAuthenticationComposition({env});
 if(!auth.ready||!isMovieMentorProductionAuthenticationOwnerProof(auth,auth.getStatus()))throw Error('studio-authentication-unavailable');
 if(connection!==mongoose.connection)throw Error('studio-ownership-connection-mismatch');
 const {db,client}=createMovieMentorCanonicalAtomicMongoConnection(connection);
 const ownershipAuthority=createMovieMentorProjectOwnershipAuthority();
 if(ownershipAuthority.getStatus().configured!==true)throw Error('studio-ownership-unconfigured');
 async function authenticateOwner(token){
  if(typeof token!=='string'||!token||/\s/.test(token))return null;
  try{
   const principal=await deriveMovieMentorPrincipal({request:{headers:{authorization:'Bearer '+token}},verifyCredential:auth.verifyCredential,expectedIssuer:auth.expectedIssuer,expectedAudience:auth.expectedAudience});
   return principal.authenticated===true?principal.principalId:null;
  }catch{return null}
 }
 const provenance=createProvenanceAuthority({db,client,authenticateOwner});
 const gate=createWritableAdmissionGate({db,client,authenticateOwner});
 const selection=createServerProjectSelectionAuthority({gate,db,client});
 const bindings=db.collection('studio_owner_vault_bindings'),projects=db.collection('projects');
 const vault=createStudioOwnerVaultAuthority({bindings,states:provenance.states,ledger:provenance.ledger,client,authenticateOwner,readSelection:selection.read});
 await vault.initialize();
 await gate.grants.createIndex({grantId:1},{unique:true});
 await gate.admissions.createIndex({projectId:1,operationId:1},{unique:true});
 await selection.receipts.createIndex({projectId:1,operationId:1},{unique:true});
 const canonicalCreatorStates=db.collection(CREATOR_STATE_COLLECTION);
 await canonicalCreatorStates.createIndex({projectId:1},{unique:true,partialFilterExpression:{projectId:{$type:'string'}}});
 await db.collection(CREATOR_STATE_OPERATION_COLLECTION).createIndex({projectId:1,principalId:1,operationId:1},{unique:true});
 const ownerships=db.collection('movie_mentor_project_ownership');
 await ownerships.createIndex({projectId:1},{unique:true});
 await ownerships.createIndex({establishmentAuthorityId:1},{unique:true});
 const atomicAccept=await createMovieMentorCreatorStateAtomicComposition({client,db}).atomicCreatorStateReadiness();
 const nativeCreation=createMovieMentorNativeProjectCreationAuthority({verifyCredential:auth.verifyCredential,expectedIssuer:auth.expectedIssuer,expectedAudience:auth.expectedAudience,ownershipAuthority});
 const registration=createNativeFilmRegistration({client,states:provenance.states,ledger:provenance.ledger,bindings,projects,ownershipAuthority,authenticateOwner,canonicalEnabled:()=>true,canonicalCreatorStates});
 // Internal application service only; do not expose until strict execution transport is integrated.
 async function establishAndRegister({token,projectId,identity}={}){
  if(!(await vault.resolve({token})).ok)return {ok:false};
  try{await nativeCreation.establishFromRequest({request:{headers:{authorization:'Bearer '+token}},projectId,identity});}
  catch{return {ok:false}}
  return registration.register({token,projectId});
 }
 const publication=await createStudioCanonicalPublication({client,db,gate,projects,ownershipAuthority});
 function canonicalPublication(){
  const execution=createMovieMentorProductionInferenceExecutionComposition(),accounting=createMovieMentorProductionInferenceSettlementComposition();
  if(!execution.ready||!accounting.ready||!isMovieMentorProductionInferenceExecutionOwnerProof(execution,execution.getStatus())||execution.getStatus().fullExecutionAuthority!==true||!isMovieMentorProductionInferenceSettlementOwnerProof(accounting,accounting.getStatus()))throw Error('canonical-execution-unavailable');
  return publication.strictAuthority({execution:execution.authority,accounting:accounting.authority});
 }
 const vaultRouter=createStudioVaultExpressRouter({authority:vault,authenticateOwner});
 return Object.freeze({authenticateOwner,vault,selection,provenance,gate,registration,establishAndRegister,atomicAccept,vaultRouter,bindCreatorTurn:publication.bind,canonicalPublication});
}
