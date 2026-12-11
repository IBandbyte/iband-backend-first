// Explicit lifecycle: no background work until start; stop drains in-flight sweep.
export function createReconciliationScheduler({reconciler,intervalMs=30000,limit=100,onError}){
 if(typeof reconciler?.sweep!=='function'||typeof onError!=='function'||!Number.isSafeInteger(intervalMs)||intervalMs<1000||intervalMs>3600000||!Number.isSafeInteger(limit)||limit<1||limit>500)throw Error('SCHEDULER_CONFIG_INVALID');
 let active=false,timer=null,pending=null,stopping=false;
 function schedule(){if(active)timer=setTimeout(tick,intervalMs);}
 function tick(){timer=null;if(!active)return;pending=Promise.resolve().then(()=>reconciler.sweep(limit)).catch(async e=>{active=false;await onError(e);}).finally(()=>{pending=null;schedule();});pending.catch(()=>{});}
 return Object.freeze({start(){if(active||stopping||pending)throw Error('SCHEDULER_BUSY');active=true;schedule();},async stop(){active=false;stopping=true;clearTimeout(timer);timer=null;try{await pending;}finally{stopping=false;}},get running(){return active;}});
}
