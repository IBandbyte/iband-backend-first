import {prepareProductionApplicationBoot} from './ProductionApplicationBoot.mjs';
// Bind only the parent's already-connected database; never connect or disconnect here.
export function prepareProductionMongooseBinding({app,connection,collectionNames,hostOptions,prepare=prepareProductionApplicationBoot}){
 const keys=['assets','versions','cuts','selections','approvals','jobs','drafts'];
 if(!connection||typeof connection.getClient!=='function'||typeof prepare!=='function')throw Error('MONGOOSE_CONNECTION_REQUIRED');
 const names=keys.map(k=>collectionNames?.[k]);
 if(names.some(n=>typeof n!=='string'||!/^movie_mentor_production_[a-z0-9_]+$/.test(n))||new Set(names).size!==keys.length)throw Error('PRODUCTION_COLLECTION_NAMES_REQUIRED');
 let bound;
 const current=()=>{if(connection.readyState!==1||typeof connection.db?.collection!=='function')throw Error('MONGO_READINESS_REQUIRED');const client=connection.getClient();if(typeof client?.startSession!=='function')throw Error('MONGO_CLIENT_REQUIRED');return {db:connection.db,client};};
 const checkBinding=()=>{const latest=current();if(latest.db!==bound.db||latest.client!==bound.client)throw Error('MONGO_BINDING_CHANGED');};
 // Cursor operations are lazy; retain native receiver and fence each supported method.
 const cursors=new WeakMap();
 const fenceCursor=cursor=>{if(cursors.has(cursor))return cursors.get(cursor);const proxy=new Proxy({}, {get(_target,prop){if(prop==='then')return undefined;if(prop==='close')return (...args)=>Reflect.apply(cursor.close,cursor,args);checkBinding();if(prop===Symbol.asyncIterator){if(typeof cursor[prop]!=='function')throw Error('MONGO_CURSOR_MEMBER_UNSUPPORTED');return ()=>{checkBinding();const iterator=Reflect.apply(cursor[prop],cursor,[]);const fenced={async next(...args){checkBinding();const result=await Reflect.apply(iterator.next,iterator,args);checkBinding();return result;},async return(...args){return typeof iterator.return==='function'?Reflect.apply(iterator.return,iterator,args):{done:true};},[Symbol.asyncIterator](){return this;}};return Object.freeze(fenced);};}const method=cursor[prop];if(typeof method!=='function')throw Error('MONGO_CURSOR_MEMBER_UNSUPPORTED');if(!['toArray','next','tryNext','hasNext','sort','limit','skip','project','batchSize','rewind'].includes(prop))throw Error('MONGO_CURSOR_MEMBER_UNSUPPORTED');return (...args)=>{checkBinding();const result=Reflect.apply(method,cursor,args);if(result===cursor)return proxy;if(result&&typeof result.then==='function')return Promise.resolve(result).then(value=>{checkBinding();return value;});return result;};}});cursors.set(cursor,proxy);return proxy;};
 const collections=Object.fromEntries(keys.map((k,i)=>[k,new Proxy({}, {get(_target,prop){if(!bound)throw Error('MONGO_READINESS_REQUIRED');const now=current();if(now.db!==bound.db||now.client!==bound.client)throw Error('MONGO_BINDING_CHANGED');const c=bound.collections[i];const value=c[prop];return typeof value==='function'?(...args)=>{const latest=current();if(latest.db!==bound.db||latest.client!==bound.client)throw Error('MONGO_BINDING_CHANGED');const result=Reflect.apply(value,c,args);if(result&&typeof result.then==='function')return Promise.resolve(result).then(resolved=>{const completed=current();if(completed.db!==bound.db||completed.client!==bound.client)throw Error('MONGO_BINDING_CHANGED');return resolved;});if(result&&typeof result.toArray==='function'&&typeof result.close==='function')return fenceCursor(result);return result;}:value;}})]));
 const client={startSession(...args){if(!bound)throw Error('MONGO_READINESS_REQUIRED');const now=current();if(now.db!==bound.db||now.client!==bound.client)throw Error('MONGO_BINDING_CHANGED');const session=bound.client.startSession(...args);
 if(!session||typeof session.withTransaction!=='function')return session;
 const check=()=>{const latest=current();if(latest.db!==bound.db||latest.client!==bound.client)throw Error('MONGO_BINDING_CHANGED');};
 // Keep the native session identity for driver operations; fence transaction entry and retries.
 // Fence explicit commit admission, including driver retries that call this method.
 const commit=session.commitTransaction;
 if(typeof commit==='function')Object.defineProperty(session,'commitTransaction',{value:async function(...args){check();const result=await Reflect.apply(commit,session,args);check();return result;},writable:false,configurable:false});
 const transaction=session.withTransaction;
 const fenced=async function(callback,...rest){check();const result=await Reflect.apply(transaction,session,[async (...callbackArgs)=>{check();const result=await callback(...callbackArgs);check();return result;},...rest]);check();return result;};
 Object.defineProperty(session,'withTransaction',{value:fenced,writable:false,configurable:false});
 return session;}};
 const boot=prepare({app,hostOptions:{...hostOptions,collections,client}});
 return Object.freeze({get state(){return boot.state;},startAfterMongoReady(){const now=current();if(bound&&(now.db!==bound.db||now.client!==bound.client))throw Error('MONGO_BINDING_CHANGED');if(!bound)bound={...now,collections:names.map(n=>now.db.collection(n))};return boot.startAfterMongoReady(true);},stopBeforeMongoDisconnect(){return boot.stopBeforeMongoDisconnect();}});
}
