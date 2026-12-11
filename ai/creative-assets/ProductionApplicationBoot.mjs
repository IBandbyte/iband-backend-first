import {installProductionApplication} from './ProductionApplicationIntegration.mjs';
// Register before parsers. The parent owns Mongo readiness, listener and disconnect.
export function prepareProductionApplicationBoot({app,hostOptions,install=installProductionApplication}){
 const lifecycle=install({app,hostOptions});
 let startup,shutdown,retired=false;
 return Object.freeze({
  get state(){return lifecycle.state;},
  startAfterMongoReady(readiness){
   if(retired)throw Error('PRODUCTION_BOOT_RETIRED');
   if(readiness!==true)throw Error('MONGO_READINESS_REQUIRED');
   if(!startup)startup=Promise.resolve().then(()=>{if(retired)throw Error('PRODUCTION_BOOT_RETIRED');return lifecycle.start();});
   return startup;
  },
  stopBeforeMongoDisconnect(){
   retired=true;
   if(!shutdown)shutdown=Promise.resolve().then(()=>lifecycle.stop());
   return shutdown;
  }
 });
}
