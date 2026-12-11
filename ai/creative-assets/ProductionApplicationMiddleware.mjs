// Install before host body parsers; host retains listener and error handling.
export function createProductionApplicationMiddleware(lifecycle){
 if(typeof lifecycle?.http!=='function')throw Error('PRODUCTION_LIFECYCLE_REQUIRED');
 return function productionMiddleware(req,res,next){
  let path;try{path=new URL(req.originalUrl??req.url,'http://localhost').pathname;}catch(error){return next(error);}
  if(!/^\/(production|private-film)(\/|$)/.test(path))return next();
  if(req.originalUrl!==undefined&&req.originalUrl!==req.url)return next(Error('PRODUCTION_ROOT_MOUNT_REQUIRED'));
  if(req.readableEnded||req.body!==undefined)return next(Error('PRODUCTION_RAW_REQUEST_REQUIRED'));
  return Promise.resolve().then(()=>lifecycle.http(req,res)).catch(next);
 };
}
