// Mount only the production namespace; leave unrelated application routes untouched.
export function createProductionMount({production,fallback}) {
 if(typeof production?.http!=='function'||typeof fallback!=='function')throw Error('MOUNT_DEPENDENCIES_REQUIRED');
 return async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/production'||path.startsWith('/production/')||path==='/private-film'||path.startsWith('/private-film/'))return production.http(req,res);
  return fallback(req,res);
 };
}
