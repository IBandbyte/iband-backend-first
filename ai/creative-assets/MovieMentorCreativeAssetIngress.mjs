import {prepareProductionMongooseBinding} from './ProductionMongooseBinding.mjs';
import {observeMovieMentorEntitlement} from '../MovieMentorEntitlementIssuanceMongoStore.js';
import {MOVIE_MENTOR_INFERENCE_ENTITLEMENT_COLLECTION} from '../MovieMentorInferenceSpendMongoStore.js';

export const CREATIVE_ASSET_COLLECTIONS = Object.freeze(Object.fromEntries(
 ['assets','versions','cuts','selections','approvals','jobs','drafts']
  .map(name=>[name,'movie_mentor_production_'+name])
));

const paths=/^\/(production|private-film)(\/|$)/i;
const deny=(res,status)=>res.status(status).set('Cache-Control','no-store').json({ok:false});

export function prepareMovieMentorCreativeAssetIngress({app,connection,env=process.env,generationEvidence}){
 if(env.MOVIE_MENTOR_CREATIVE_ASSETS_ENABLED!=='true')return null;
 let studio;
 app.use((req,res,next)=>{
  if(!paths.test(req.path))return next();
  if(!studio||connection.readyState!==1)return deny(res,503);
  return next();
 });
 const binding=prepareProductionMongooseBinding({
  app,connection,collectionNames:CREATIVE_ASSET_COLLECTIONS,
  hostOptions:{
   root:env.MOVIE_MENTOR_CREATIVE_MEDIA_ROOT,
   authenticate(req){
    // Streaming reads recheck active Clerk session proof as bytes are delivered.
    const token=/^Bearer ([^\s]+)$/.exec(req.get('authorization')||'')?.[1];
    return token ? studio?.authenticateOwner(token) : null;
   },
   authorize(ownerId,projectId){return studio?.authorizeCreativeAssetProject(ownerId,projectId);},
   readGenerationContext:(ownerId,projectId)=>studio?.readGenerationContext?.(ownerId,projectId),
   generationEvidence:{...generationEvidence,budgetStore:{
    read:(...args)=>studio?.productionBudgetStore?.read(...args),
    approve:input=>studio?.productionBudgetStore?.approve(input),
   },async readBalance(ownerId){
    const db=connection.db;
    if(connection.readyState!==1||!db)return null;
    const observed=await observeMovieMentorEntitlement(db.collection(MOVIE_MENTOR_INFERENCE_ENTITLEMENT_COLLECTION),ownerId)
     .catch(error=>{if(error.code===26)return null;throw error;});
    return connection.readyState===1&&connection.db===db?observed:null;
   }},
   onError(){console.error('[creative-assets] reconciliation suspended');},
  }
 });
 app.use((error,req,res,next)=>{
  if(!paths.test(req.path)||res.headersSent)return next(error);
  return deny(res,503);
 });
 return Object.freeze({
  async start(studioAuthority){
   if(!studioAuthority)throw Error('CREATIVE_ASSET_STUDIO_REQUIRED');
   await binding.startAfterMongoReady();
   studio=studioAuthority;
  },
  async stop(){
   await binding.stopBeforeMongoDisconnect();
   studio=undefined;
  }
 });
}
