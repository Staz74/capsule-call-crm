import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { githubWake, drainWakes } from '../supabase/functions/_shared/dot-wake.mjs';
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const config={key:privateKey.export({type:'pkcs1',format:'pem'}),app:'6247412',installation:'193609740',pr:3};
const nonce='12345678-1234-1234-1234-123456789abc';
test('reports token rejection without exposing credentials',async()=>{
  await assert.rejects(githubWake(config,nonce,async()=>new Response('',{status:401})),/github_token_401/);
});

test('checks installation permissions after a token validation error',async()=>{
  const calls=[];
  await assert.rejects(githubWake(config,nonce,async(url)=>{
    calls.push(new URL(url).pathname);
    if(url.endsWith('/access_tokens')) return new Response('',{status:422});
    return Response.json({permissions:{pull_requests:'read',issues:'write'}});
  }),/github_token_422/);
  assert.deepEqual(calls,['/app/installations/193609740/access_tokens','/app/installations/193609740']);
});
test('publishes once and reconciles the same nonce',async()=>{
  let posted=[];
  const fetcher=async(url,opts)=>{
    let data;
    if(url.includes('/access_tokens')) {
      assert.deepEqual(JSON.parse(opts.body).permissions,{pull_requests:'write'});
      data={token:'test'};
    }
    else if(url.includes('/pulls/')) data={state:'open',draft:true,head:{ref:'dot-wake-only'}};
    else if(url.includes('/comments')&&opts.method==='POST') {
      data={...JSON.parse(opts.body),performed_via_github_app:{id:6247412}};posted.push(data);
    } else if(url.includes('/comments')) data=posted;
    else data={private:true};
    return Response.json(data);
  };
  await githubWake(config,nonce,fetcher);
  await githubWake(config,nonce,fetcher);
  assert.equal(posted.length,1);
});
