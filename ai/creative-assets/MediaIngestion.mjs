import {validateMediaFormat} from "./MediaFormatValidation.mjs";
const kinds=new Set(['image','video','audio','script','subtitle']);
export function createMediaIngestion({media,maxBytes=8*1024*1024,maxConcurrent=4}){
 if(typeof media?.put!=='function'||!Number.isSafeInteger(maxBytes)||maxBytes<1||!Number.isSafeInteger(maxConcurrent)||maxConcurrent<1)throw Error('INGEST_CONFIG');
 let active=0;
 return async({actor,projectId,kind,req})=>{
 if(!kinds.has(kind))throw Error('INGEST_KIND');
 if(active>=maxConcurrent)throw Error('INGEST_BUSY');
 active++;try{
 const chunks=[];let size=0;
 for await(const chunk of req){size+=chunk.length;if(size>maxBytes)throw Error('INGEST_LIMIT');chunks.push(chunk);}
 if(!size||req.aborted||req.complete===false)throw Error('INGEST_INCOMPLETE');
 const bytes=Buffer.concat(chunks);await validateMediaFormat({kind,bytes});
 return await media.put({actor,projectId,kind,bytes});
 }finally{active--;}
 };
}
