import {createProductionHost} from './ProductionHost.mjs';
import {createProductionApplicationMiddleware} from './ProductionApplicationMiddleware.mjs';
// Install once, before parsers. The caller owns listener, Mongo and shutdown order.
const installed=new WeakSet();
export function installProductionApplication({app,hostOptions,createHost=createProductionHost}){
 if(typeof app?.use!=='function'||typeof createHost!=='function')throw Error('APPLICATION_REQUIRED');
 if(installed.has(app))throw Error('PRODUCTION_ALREADY_INSTALLED');
 installed.add(app);
 try{
 const lifecycle=createHost({...hostOptions,fallback:()=>{throw Error('PRODUCTION_NAMESPACE_ESCAPE');}});
 if(typeof lifecycle?.start!=='function'||typeof lifecycle?.stop!=='function')throw Error('PRODUCTION_LIFECYCLE_REQUIRED');
 const middleware=createProductionApplicationMiddleware(lifecycle);
 let active=false;
 const guarded=(req,res,next)=>active?middleware(req,res,next):next();
 app.use(guarded);active=true;
 return Object.freeze({start:()=>lifecycle.start(),stop:()=>lifecycle.stop(),get state(){return lifecycle.state;}});
 }catch(error){installed.delete(app);throw error;}
}
