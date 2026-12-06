import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {createPostgresBlenderAuthenticator,hashBlenderCallbackProof} from './postgres-worker-auth.mjs';

const secret = Buffer.alloc(32, 15);
const token = secret.toString('base64url');
const digest = createHash('sha256').update(secret).digest('hex');
const id = 'test-worker-enrollment';
test('malformed, aliased and weak-length bearer cannot query the database', async()=>{
  const authenticate=createPostgresBlenderAuthenticator({sql(){assert.fail('untrusted token reached DB')}});
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const alias=token.slice(0,-1)+alphabet[alphabet.indexOf(token.at(-1))+1];
  assert(Buffer.from(alias,'base64url').equals(secret));
  for(const malformed of [null,undefined,123,'abcd',token+'=',token+' ',alias,token+'A']){
    assert.equal(await authenticate(malformed),null);
    assert.throws(()=>hashBlenderCallbackProof(malformed));
  }
});
test('auth queries by hash + exact enrolled worker, never raw bearer',async()=>{
  const authenticate=createPostgresBlenderAuthenticator({sql(query,...values){
    const statement=query.join('?');
    assert.match(statement,/worker_subject = \?/);
    assert.match(statement,/callback_token_sha256 = \?/);
    assert.match(statement,/revoked_at IS NULL/);
    assert.deepEqual(values,['CSADI-Linux',digest]);
    assert(!statement.includes(token));
    return [{id}];
  }});
  assert.deepEqual(await authenticate(token),{id,active:true});
  assert.equal(hashBlenderCallbackProof(token),digest);
});
test('unknown or revoked callback key fails closed with no user/ME fallback',async()=>{
  const authenticate=createPostgresBlenderAuthenticator({sql:()=>[]});
  assert.equal(await authenticate(token),null);
});
test('the candidate PostgreSQL repository cannot be tricked into using a generic channel authenticator',async()=>{
  const {createPostgresBinaryRepository}=await import('./postgres-store.mjs');
  const repo=createPostgresBinaryRepository({
    sql:(query,...args)=>{
      assert.deepEqual(args,['CSADI-Linux',digest]);
      return [];
    },
    authorizeCanvasSession:()=>{},resolveTrustedCanvasRequest:()=>{},completeViaCanvasRunLifecycle:()=>{},
    authenticatePrivateWorker:()=>assert.fail('shared transport authenticator ran'),
  });
  assert.equal(await repo.authenticatePrivateWorker(token),null);
});
