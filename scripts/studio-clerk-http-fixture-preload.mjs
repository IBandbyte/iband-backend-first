// Test-only transport boundary. Never imported by server.js or production code.
import assert from 'node:assert/strict';
const endpoint=new URL(process.env.STUDIO_COURT_CLERK_ENDPOINT);
assert.equal(process.env.NODE_ENV,'test');
assert.equal(endpoint.protocol,'http:');
assert.equal(endpoint.hostname,'127.0.0.1');
assert.match(process.env.MONGO_URI,/^mongodb:\/\/127\.0\.0\.1:27017\/studio_browser_acceptance\?/);
assert.ok(['','sk_test_isolated_session_court'].includes(process.env.MOVIE_MENTOR_CLERK_SECRET_KEY));
const original=globalThis.fetch.bind(globalThis);
globalThis.fetch=(input,init)=>{
 const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
 if(url.hostname==='api.clerk.com'){
  assert.match(url.pathname,/^\/v1\/sessions\/[a-z-]+$/);
  const target=new URL(url.pathname,endpoint);
  return original(target,init);
 }
 if(url.hostname!=='127.0.0.1'&&url.hostname!=='localhost')throw Error('isolated-court-network-denied');
 return original(input,init);
};
