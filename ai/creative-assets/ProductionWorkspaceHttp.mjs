import {createHash} from 'node:crypto';
import {createPrivateFilmHttp} from './PrivateFilmHttp.mjs';
const valid=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
export function createProductionWorkspaceHttp({authenticate,authorize,cuts,selections,approvals,jobs,recovery,assets,versions,previewAsset,ingest,drafts,describeRender,regeneration,preparation,failureReview,quoteReview,budget,sceneReview,strict=false}){
 const delivery=createPrivateFilmHttp({authenticate,recovery,authorize,strict});
 const operations={...(drafts?{saveDraft:i=>drafts.save(i),readDraft:i=>drafts.read(i)}:{}),registerAsset:i=>assets.register(i),readAsset:i=>assets.read(i),appendVersion:i=>versions.append(i),readVersion:i=>versions.read(i),saveCut:i=>cuts.save(i),readCut:i=>cuts.read(i),selectVersion:i=>selections.select(i),readSelection:i=>selections.read(i),readApproval:i=>approvals.read(i),renderStatus:i=>jobs.status(i),approveCut:i=>approvals.approve(i),withdrawApproval:i=>approvals.withdraw(i),render:i=>jobs.execute(i),recover:i=>recovery.recover(i)};
 const reviewOperations=regeneration?{
  analyzeRegeneration: input=>regeneration.analyze(input),
  checkRegenerationSource: input=>regeneration.checkSource(input),
 }:{};
 reviewOperations.listCuts=async input=>{
  if(Object.keys(input).some(key=>!['actor','projectId','after'].includes(key)))throw Error('CUT_LIST_INPUT_INVALID');
  const page=await cuts.list(input);
  const {cutId,cutDigest}=await approvals.read(input);
  return {...page,approval:cutId?{cutId,cutDigest}:null};
 };
 if(describeRender)reviewOperations.describeRender=describeRender;
 if(preparation)reviewOperations.reviewGenerationPreparation=input=>preparation.prepare(input);
 if(failureReview)reviewOperations.reviewGenerationFailure=input=>failureReview.review(input);
 function credentialBound(input,req){
  const credential=/^Bearer ([^\s]+)$/.exec(req.headers.authorization??'')?.[1];
  if(!credential)throw Error('QUOTE_SESSION_REQUIRED');
  const sessionBinding=createHash('sha256').update('media-quote-session-v1\0').update(credential).digest('hex');
  return {...input,sessionBinding};
 }
 if(sceneReview){
  reviewOperations.listShotVersions=input=>sceneReview.catalog(input);
  reviewOperations.planShotPlayback=input=>sceneReview.playback(input);
  reviewOperations.planCutPlayback=input=>sceneReview.playCut(input);
  reviewOperations.planDraftPlayback=input=>sceneReview.playDraft(input);
  reviewOperations.reviewScene=(input,req)=>sceneReview.review(credentialBound(input,req));
  reviewOperations.saveShotRevision=(input,req)=>sceneReview.save(credentialBound(input,req),async()=>await authenticate(req)===input.actor);
 }
 if(quoteReview)reviewOperations.reviewGenerationQuote=(input,req)=>quoteReview.review(credentialBound(input,req));
 if(budget){
  reviewOperations.readProductionBudget=input=>{
   if(Object.keys(input).length!==2)throw Error('BUDGET_READ_INVALID');
   return budget.read(input);
  };
  reviewOperations.forecastProductionBudget=(input,req)=>budget.preview(credentialBound(input,req));
  reviewOperations.approveProductionBudget=(input,req)=>budget.approve(credentialBound(input,req),async()=>await authenticate(req)===input.actor);
 }
 Object.assign(operations,reviewOperations);
 return async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');
 const send=(status,data)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
 try{
 const path=new URL(req.url,'http://localhost').pathname;
 if(path.startsWith('/private-film/'))return await delivery(req,res);
 const preview=/^\/production\/([A-Za-z0-9_-]{1,128})\/assetPreview\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/.exec(path);
 if(preview&&previewAsset){if(req.method!=='GET')return send(405,{error:'METHOD'});const actor=await authenticate(req);if(!valid(actor))return send(401,{error:'AUTH_REQUIRED'});if(await authorize(actor,preview[1])!==true)return send(403,{error:'ACCESS_DENIED'});const bytes=await previewAsset({actor,projectId:preview[1],familyId:preview[2],versionId:preview[3]});if(await authenticate(req)!==actor||await authorize(actor,preview[1])!==true)return send(403,{error:'ACCESS_DENIED'});res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment');res.setHeader('Content-Length',bytes.length);return res.end(bytes);}
 const upload=/^\/production\/([A-Za-z0-9_-]{1,128})\/ingest\/(image|video|audio|script|subtitle)$/.exec(path);
 if(upload&&ingest){
 if(req.method!=='POST')return send(405,{error:'METHOD'});
 const actor=await authenticate(req);if(!valid(actor))return send(401,{error:'AUTH_REQUIRED'});
 if(await authorize(actor,upload[1])!==true)return send(403,{error:'ACCESS_DENIED'});
 if(req.headers['content-type']!=='application/octet-stream')return send(415,{error:'BINARY_REQUIRED'});
 return send(200,await ingest({actor,projectId:upload[1],kind:upload[2],req}));
 }
 const m=/^\/production\/([A-Za-z0-9_-]{1,128})\/([A-Za-z]+)$/.exec(path);
 if(!m||!Object.hasOwn(operations,m[2])||(['registerAsset','readAsset'].includes(m[2])&&!assets)|| (['appendVersion','readVersion'].includes(m[2])&&!versions))return send(404,{error:'NOT_FOUND'});
 if(req.method!=='POST')return send(405,{error:'METHOD'});
 const actor=await authenticate(req);if(!valid(actor))return send(401,{error:'AUTH_REQUIRED'});
 if(await authorize(actor,m[1])!==true)return send(403,{error:'ACCESS_DENIED'});
 if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'JSON_REQUIRED'});
 let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>262144)return send(413,{error:'BODY_LIMIT'});chunks.push(chunk);}
 let body;try{body=JSON.parse(Buffer.concat(chunks).toString());}catch{return send(400,{error:'INVALID_JSON'});}
 if(!body||typeof body!=='object'||Array.isArray(body)||['actor','ownerId','projectId','sessionBinding'].some(k=>Object.hasOwn(body,k)))return send(400,{error:'INVALID_SCOPE'});
 const result=await operations[m[2]]({...body,actor,projectId:m[1]},req);
 if(Object.hasOwn(reviewOperations,m[2])&&(await authenticate(req)!==actor||await authorize(actor,m[1])!==true))return send(403,{error:'ACCESS_DENIED'});
 // Never expose internal worker claim tokens or storage receipts.
 if(['render','recover','renderStatus'].includes(m[2]))return send(200,{jobId:result.jobId,state:result.state,cutId:result.cutId,cutDigest:result.cutDigest,approvalRevision:result.approvalRevision,...(result.profile?{profile:result.profile}:{})});
 return send(200,result??null);
 }catch{return send(409,{error:'OPERATION_DENIED'});}
 };
}
