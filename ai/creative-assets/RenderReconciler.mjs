// Explicit bounded maintenance operation; never dispatches rendering.
export function createRenderReconciler({store}){
 if(typeof store?.listExpired!=='function'||typeof store?.expireLeaseDatabase!=='function')throw Error('RECONCILER_STORE_REQUIRED');
 let busy=false;
 return Object.freeze({async sweep(limit=100){
 if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw Error('RECONCILER_LIMIT_INVALID');
 if(busy)throw Error('RECONCILER_BUSY');busy=true;
 try{const rows=await store.listExpired(limit);if(!Array.isArray(rows)||rows.length>limit)throw Error('RECONCILER_BATCH_INVALID');
 let retired=0,skipped=0;for(const row of rows){if(row.state!=='running'||typeof row.jobId!=='string'||typeof row.token!=='string'||!Number.isSafeInteger(row.leaseUntil))throw Error('RECONCILER_ROW_INVALID');const result=await store.expireLeaseDatabase(row.jobId,row.token,row.leaseUntil);if(!result){skipped++;continue;}if(result.jobId!==row.jobId||result.token!==row.token||result.leaseUntil!==row.leaseUntil||result.state!=='interrupted')throw Error('RECONCILER_RETIREMENT_INVALID');retired++;}return {examined:rows.length,retired,skipped};}finally{busy=false;}
 }});
}
