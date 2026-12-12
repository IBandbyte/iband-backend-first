// Interpret a single HTTP byte range against the verified object length.
export function privateFilmRange(range,length){
 if(range===undefined)return {start:0,end:length-1};
 const match=/^bytes=(\d*)-(\d*)$/.exec(range);
 if(!match||(!match[1]&&!match[2]))return null;
 if(!match[1]){
  const suffix=Number(match[2]);
  return Number.isSafeInteger(suffix)&&suffix>0
   ? {start:Math.max(0,length-suffix),end:length-1}
   : null;
 }
 const start=Number(match[1]);
 const last=match[2]?Number(match[2]):length-1;
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(last)||start<0||start>=length||last<start)return null;
 return {start,end:Math.min(last,length-1)};
}
