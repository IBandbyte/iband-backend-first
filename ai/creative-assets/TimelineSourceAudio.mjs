// Absence on a saved picture preserves the original separate-track mix.
export function embeddedAudioMetadata(streams) {
 const tracks=streams.filter(stream=>stream.codec_type==='audio');
 if(!tracks.length)return null;
 const [track]=tracks;
 const durationMs=Math.round(Number(track.duration)*1000);
 if(tracks.length!==1||!Number.isSafeInteger(track.index)||track.index<0||
   Number(track.start_time??0)!==0||!Number.isSafeInteger(durationMs)||durationMs<1||
   !Number.isSafeInteger(track.channels)||track.channels<1||track.channels>2)return {unsupported:true};
 return {streamIndex:track.index,durationMs};
}

export function attachedSound(clip, media) {
 const audio=media.embeddedAudio;
 if(clip.sourceAudio!==true||!audio)return null;
 if(audio.unsupported)throw Error('SOURCE_AUDIO_UNSUPPORTED');
 const outMs=Math.min(clip.outMs,audio.durationMs);
 return outMs>clip.inMs?{...clip,outMs}:null;
}

export function peakAudioOverlap(parts) {
 return Math.max(1,...parts.map(({startMs})=>parts.filter(part=>
  part.startMs<=startMs&&startMs<part.startMs+part.outMs-part.inMs).length));
}
