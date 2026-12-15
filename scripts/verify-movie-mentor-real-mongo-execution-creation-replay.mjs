import assert from "node:assert/strict";
import mongoose from "mongoose";
import {createMovieMentorProductionInferenceExecutionComposition} from "../ai/MovieMentorProductionInferenceExecutionComposition.js";
import {createMovieMentorProductionInferenceSpendComposition} from "../ai/MovieMentorProductionInferenceSpendComposition.js";
import {MOVIE_MENTOR_INFERENCE_EXECUTION_REQUIRED_UNIQUE_INDEXES as executionIndexes} from "../ai/MovieMentorInferenceExecutionPhysicalAuthority.js";
import {MOVIE_MENTOR_INFERENCE_SETTLEMENT_REQUIRED_UNIQUE_INDEXES as settlementIndexes} from "../ai/MovieMentorInferenceSettlementPhysicalAuthority.js";
const uri=process.env.MOVIE_MENTOR_ISOLATED_MONGO_URI;
assert.match(uri||"",/^mongodb:\/\/(?:127\.0\.0\.1|localhost):27017\//);
process.env.MONGO_URI=uri;
await mongoose.connect(uri,{autoIndex:false,serverSelectionTimeoutMS:5000});
try{
 const db=mongoose.connection.db;
 const requirements=new Map([...executionIndexes,...settlementIndexes].map(r=>[r.collection+":"+JSON.stringify(r.key),r]));
 for(const r of requirements.values())await db.collection(r.collection).createIndex(r.key,{unique:true});
 const ids={principalId:"isolated-owner",projectId:"isolated-project",creatorTurnId:"isolated-turn",requestDigest:"isolated-request-digest",ownerId:"isolated-worker"};
 const entitlements=db.collection("movie_mentor_inference_entitlement");
 const ledger=db.collection("movie_mentor_inference_spend_reservation");
 await entitlements.insertOne({domain:"iband.movie-mentor.inference-spend",schema:1,principalId:ids.principalId,
  status:"active",remainingUnits:2,reservedUnits:0,consumedUnits:0,entitlementRevision:1});
 const spend=createMovieMentorProductionInferenceSpendComposition();
 assert.equal(spend.ready,true);
 const serverAuthority={authenticated:true,projectAuthorized:true,principalId:ids.principalId,projectId:ids.projectId};
 const reserve={serverAuthority,projectId:ids.projectId,creatorTurnId:ids.creatorTurnId};
 await assert.rejects(()=>spend.authority.reserveTurn({...reserve,serverAuthority:{...serverAuthority,authenticated:false}}),
  {code:"MOVIE_MENTOR_INFERENCE_SPEND_AUTHORITY_REQUIRED"});
 await assert.rejects(()=>spend.authority.reserveTurn({...reserve,projectId:"other-project"}),
  {code:"MOVIE_MENTOR_INFERENCE_SPEND_PROJECT_CONFLICT"});
 assert.equal(await ledger.countDocuments({principalId:ids.principalId}),0);
 const minted=await spend.authority.reserveTurn(reserve);
 ids.reservationId=minted.reservationId;
 assert.equal((await ledger.findOne({reservationId:ids.reservationId})).status,"reserved");
 const rehydrated=await createMovieMentorProductionInferenceSpendComposition().authority.readReservation(ids);
 assert.equal(rehydrated.reservationId,ids.reservationId);
 assert.equal(rehydrated.rehydrated,true);
 const composition=createMovieMentorProductionInferenceExecutionComposition();
 assert.equal(composition.ready,true);
 const input={...ids,maxProviderCalls:1,assertCurrentCreationAuthority:async candidate=>({authorized:true,currentOwnershipVerified:true,transition:"execution-creation",...candidate})};
 await assert.rejects(()=>composition.authority.openExecution({...input,creatorTurnId:""}),
  {code:"MOVIE_MENTOR_INFERENCE_EXECUTION_BINDING_REQUIRED"});
 await assert.rejects(()=>composition.authority.openExecution({...input,assertCurrentCreationAuthority:undefined}),
  {code:"MOVIE_MENTOR_INFERENCE_EXECUTION_CREATION_AUTHORITY_REQUIRED"});
 await assert.rejects(()=>composition.authority.openExecution({...input,projectId:"other-project"}),
  {code:"MOVIE_MENTOR_INFERENCE_EXECUTION_RESERVATION_NOT_RESERVED"});
 const first=await composition.authority.openExecution(input);
 assert.equal(first.created,true,"Real production composition must create a durable execution");
 assert.equal(first.idempotent,false);
 assert.equal(first.executionAuthorized,true);
 const persisted=await db.collection("movie_mentor_inference_execution").findOne({creatorTurnId:ids.creatorTurnId});
 assert.ok(persisted,"Execution must be physically persisted");
 assert.equal(persisted.reservationId,ids.reservationId);
 assert.equal(persisted.phase,"active");
 const reservation=await db.collection("movie_mentor_inference_spend_reservation").findOne({reservationId:ids.reservationId});
 assert.equal(reservation.executionBindingBarrierRevision,1,"Creation must transactionally fence reservation binding");
 const replay=await composition.authority.openExecution(input);
 assert.equal(replay.idempotent,true);
 assert.equal(replay.created,false);
 assert.equal(replay.executionId,first.executionId);
 assert.equal(await db.collection("movie_mentor_inference_execution").countDocuments({creatorTurnId:ids.creatorTurnId}),1);
 assert.equal((await db.collection("movie_mentor_inference_spend_reservation").findOne({reservationId:ids.reservationId})).executionBindingBarrierRevision,1,"Replay must not rebind reservation");
 await assert.rejects(()=>composition.authority.openExecution({...input,requestDigest:"different-request"}),
  {code:"MOVIE_MENTOR_INFERENCE_EXECUTION_TURN_IDENTITY_CONFLICT"});
 await assert.rejects(()=>composition.authority.openExecution({...input,creatorTurnId:"other-turn"}),
  {code:"MOVIE_MENTOR_INFERENCE_EXECUTION_CREATE_RACE_LOST"});
 assert.equal(await db.collection("movie_mentor_inference_execution").countDocuments({reservationId:ids.reservationId}),1);
 assert.equal((await ledger.findOne({reservationId:ids.reservationId})).executionBindingBarrierRevision,1);
 const balance=await entitlements.findOne({principalId:ids.principalId});
 assert.deepEqual([balance.remainingUnits,balance.reservedUnits,balance.consumedUnits],[1,1,0]);
 console.log("GREEN: real indexed production execution composition created durable Mongo execution against reserved spend ledger, transactionally fenced reservation, and converged replay to one execution. Settlement and HTTP remain uncertified.");
 console.log("GREEN PHYSICAL_SPEND_SERVER_SCOPE_DURABLE_RESERVATION_AND_CREATOR_TURN_REPLAY_FENCE");
}finally{await mongoose.disconnect();}
