import assert from 'node:assert/strict';

const totals = {
 credits:'11', creatorEquivalentMicros:'124994', providerEstimateMicros:'45003', providerUpperMicros:'56252',
};

export async function verifyPhysicalBudget({ok,post,makeQuote,changeTariff,expireQuote,
 changeBalance,expireSessionAtCommit,observe,owner,foreign,project,rotate,closeSession,restart,openBrowser}){
 const scope={actor:owner,project};
 const read=()=>ok('readProductionBudget',{},scope);
 const preview=proposal=>ok('forecastProductionBudget',proposal,scope);
 const approve=body=>post('approveProductionBudget',body,scope);
 const body=(proposal,result,decisionId)=>({...proposal,proposalToken:result.proposalToken,decisionId});
 const plan=[
  {id:'first',sceneId:'scene-1',label:'First frame',quote:await makeQuote('scene-1')},
  {id:'second',sceneId:'scene-1',label:'Second frame, same plan',quote:await makeQuote('scene-1')},
  {id:'third',sceneId:'scene-2',label:'Final frame',quote:await makeQuote('scene-2')},
 ];
 const before=await observe();
 const partial={expectedRevision:0,contingencyBps:1250,lines:[...plan.slice(0,2),{...plan[2],quote:null}]};
 const incomplete=await preview(partial);
 assert.equal(incomplete.forecast.complete,false);
 assert.equal(incomplete.forecast.knownSubtotal.credits,'6');
 assert.equal(incomplete.forecast.total,null);
 assert.equal(incomplete.forecast.lines.find(line=>line.id==='third').status,'missing');
 assert.equal(incomplete.proposalToken,null);

 const proposal={...partial,lines:[...plan,plan[0]]};
 const current=await preview(proposal);
 assert.equal(current.forecast.lines.length,3,'same intended output only counts once');
 assert.deepEqual(current.forecast.total,totals);
 assert.equal(current.forecast.scenes.find(scene=>scene.id==='scene-1').knownSubtotal.credits,'6');
 assert.equal(current.forecast.scenes.find(scene=>scene.id==='scene-2').knownSubtotal.credits,'3');
 assert.equal(current.forecast.availableCredits,'6');
 assert.equal(current.forecast.shortfall,'5');
 assert.equal(current.forecast.contingency.credits,'2');
 assert.equal(current.forecast.enforceableProviderMaximumMicros,null);
 assert.equal((await post('readProductionBudget',{},{actor:foreign})).status,403);
 assert.equal((await post('readProductionBudget',{},{actor:owner,project:'other-film'})).status,403);
 assert.equal((await post('approveProductionBudget',body(proposal,current,'scope-denied'),{actor:rotate,project})).status,409);
 closeSession(true);
 try{assert.equal((await approve(body(proposal,current,'session-denied'))).status,401);}
 finally{closeSession(false);}
 assert.equal(await expireSessionAtCommit(body(proposal,current,'session-late-denied')),409);
 assert.deepEqual(await observe(),before);

 const first=body(proposal,current,'approve-first');
 const competing=body({...proposal,lines:plan},current,'approve-competing');
 const responses=await Promise.all([approve(first),approve(competing)]);
 assert.deepEqual(responses.map(response=>response.status).sort(),[200,409]);
 const winner=responses[0].ok?first:competing;
 const committed=await (responses[0].ok?responses[0]:responses[1]).json();
 const replay=await approve(winner);
 assert.equal(replay.status,200,'an identical retry after a lost acknowledgement recovers the approval');
 assert.deepEqual((await replay.json()).approved,committed.approved);
 assert.equal((await read()).history.length,1);
 assert.deepEqual(committed.approved.forecast.total,totals);
 console.log('GREEN PRODUCTION_BUDGET_PHYSICAL_TWO_SCENES_DEDUP_ROUNDING_SHORTFALL_AND_EXACTLY_ONCE');

 const next={...proposal,expectedRevision:1,lines:plan};
 const pending=await preview(next);
 const restoreTariff=changeTariff();
 try{
  assert.equal((await approve(body(next,pending,'changed-price'))).status,409);
  const changed=await preview(next);
  assert.equal(changed.forecast.complete,false);
  assert.ok(changed.forecast.lines.some(line=>line.status==='changed'));
  assert.deepEqual((await read()).history[0].forecast.total,totals);
 }finally{restoreTariff();}
 const restoreTime=expireQuote();
 try{
  assert.equal((await approve(body(next,pending,'expired-price'))).status,409);
  assert.ok((await preview(next)).forecast.lines.every(line=>line.status==='expired'));
 }finally{restoreTime();}
 const restoreBalance=await changeBalance();
 try{
  assert.equal((await approve(body(next,pending,'changed-balance'))).status,409);
  const observed=await preview(next);
  assert.equal(observed.forecast.availableCredits,'5');
  assert.equal(observed.forecast.shortfall,'6');
  assert.deepEqual((await read()).history[0].forecast.total,totals);
 }finally{await restoreBalance();}
 await openBrowser({totals});
 await restart();
 const after=await read();
 assert.equal(after.revision,3);
 assert.deepEqual(after.history[0].forecast.total,totals);
 assert.deepEqual(after.history[1].forecast.total,totals);
 assert.deepEqual(after.history[2].forecast.total,totals);
 assert.deepEqual((await (await approve(winner)).json()).approved,committed.approved);
 await openBrowser({totals,afterRestart:true});
 assert.deepEqual(await observe(),before);
 console.log('GREEN PRODUCTION_BUDGET_PHYSICAL_STALE_APPROVAL_HISTORY_RESTART_AND_NO_FINANCIAL_WRITES');
}
