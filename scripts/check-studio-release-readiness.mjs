import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

export const STUDIO_ACCEPTANCE_ORIGIN = 'http://127.0.0.1:4173';
export const STUDIO_ACCEPTANCE_DATABASE = 'mongodb://127.0.0.1:27017/studio_genuine_application?replicaSet=rs0';
const clerkBindings = [
 'MOVIE_MENTOR_CLERK_SECRET_KEY', 'MOVIE_MENTOR_CLERK_JWT_KEY', 'MOVIE_MENTOR_CLERK_ISSUER',
 'MOVIE_MENTOR_AUDIENCE', 'MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON', 'STUDIO_CLERK_TEST_USER_ID'
];

export function inspectStudioReleaseConfiguration(env, {live = false} = {}) {
 const required = [...clerkBindings, 'MOVIE_MENTOR_ISOLATED_MONGO_URI'];
 if(live)required.push('IBAND_AI_PROVIDER','IBAND_AI_MODEL','IBAND_AI_API_KEY','IBAND_AI_BASE_URL');
 // Check credential bindings by name only. The genuine verifier validates credentials after authorization.
 const missing = required.filter(name => !Object.hasOwn(env,name));
 const invalid = [];
 if(env.STUDIO_GENUINE_CLERK_TEST!=='true')invalid.push('STUDIO_GENUINE_CLERK_TEST');
 if((env.STUDIO_AI_PROVIDER_TEST==='true')!==live)invalid.push('STUDIO_AI_PROVIDER_TEST');
 if(!missing.includes('MOVIE_MENTOR_ISOLATED_MONGO_URI')&&
    env.MOVIE_MENTOR_ISOLATED_MONGO_URI!==STUDIO_ACCEPTANCE_DATABASE)invalid.push('MOVIE_MENTOR_ISOLATED_MONGO_URI');
 if(!missing.includes('MOVIE_MENTOR_CLERK_ISSUER')){
  try{
   const issuer=new URL(env.MOVIE_MENTOR_CLERK_ISSUER);
   if(issuer.protocol!=='https:'||!issuer.hostname.endsWith('.clerk.accounts.dev')||
      issuer.origin!==issuer.href.replace(/\/$/,''))invalid.push('MOVIE_MENTOR_CLERK_ISSUER');
  }catch{invalid.push('MOVIE_MENTOR_CLERK_ISSUER');}
 }
 if(!missing.includes('MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON')){
  try{
   const parties=JSON.parse(env.MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON);
   if(!Array.isArray(parties)||parties.length!==1||parties[0]!==STUDIO_ACCEPTANCE_ORIGIN)
    invalid.push('MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON');
  }catch{invalid.push('MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON');}
 }
 if(live){
  if(!missing.includes('IBAND_AI_PROVIDER')&&env.IBAND_AI_PROVIDER!=='openai')invalid.push('IBAND_AI_PROVIDER');
  if(!missing.includes('IBAND_AI_BASE_URL')&&env.IBAND_AI_BASE_URL!=='https://api.openai.com/v1/responses')invalid.push('IBAND_AI_BASE_URL');
  if(!missing.includes('IBAND_AI_MODEL')&&!env.IBAND_AI_MODEL?.trim())invalid.push('IBAND_AI_MODEL');
 }
 return {mode:live?'live-provider':'controlled-provider',missing,invalid};
}

function selfTest(){
 const fake={STUDIO_GENUINE_CLERK_TEST:'true',MOVIE_MENTOR_CLERK_ISSUER:'https://fixture.clerk.accounts.dev',
  MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON:JSON.stringify([STUDIO_ACCEPTANCE_ORIGIN]),
  MOVIE_MENTOR_ISOLATED_MONGO_URI:STUDIO_ACCEPTANCE_DATABASE,MOVIE_MENTOR_AUDIENCE:'fixture'};
 for(const name of ['MOVIE_MENTOR_CLERK_SECRET_KEY','MOVIE_MENTOR_CLERK_JWT_KEY','STUDIO_CLERK_TEST_USER_ID','IBAND_AI_API_KEY'])
  Object.defineProperty(fake,name,{get(){assert.fail('Credential values are out of scope');}});
 assert.deepEqual(inspectStudioReleaseConfiguration(fake),{mode:'controlled-provider',missing:[],invalid:[]});
 fake.STUDIO_AI_PROVIDER_TEST='true';
 assert.deepEqual(inspectStudioReleaseConfiguration(fake).invalid,['STUDIO_AI_PROVIDER_TEST']);
 delete fake.STUDIO_AI_PROVIDER_TEST;
 fake.MOVIE_MENTOR_ISOLATED_MONGO_URI='mongodb://example.invalid/production';
 fake.MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON='["https://example.invalid"]';
 assert.deepEqual(inspectStudioReleaseConfiguration(fake).invalid,
  ['MOVIE_MENTOR_ISOLATED_MONGO_URI','MOVIE_MENTOR_CLERK_AUTHORIZED_PARTIES_JSON']);
 console.log('GREEN STUDIO_RELEASE_PREFLIGHT_DENIES_WRONG_ORIGIN_DATABASE_AND_UNREQUESTED_PROVIDER_MODE');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const mode=process.argv[2];
 if(mode==='--self-test')selfTest();
 else if(mode===undefined||mode==='--live'){
  const report=inspectStudioReleaseConfiguration(process.env,{live:mode==='--live'});
  console.log(JSON.stringify(report));
  if(report.missing.length||report.invalid.length)process.exitCode=1;
 }else throw Error('unsupported-preflight-mode');
}
