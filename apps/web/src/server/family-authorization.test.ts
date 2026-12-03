import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as module from './family-authorization';

const grant = { protocolVersion: 1 as const, authorizationRef: `work-authorization:${'a'.repeat(64)}`, operation: 'create' as const, payloadHash: 'b'.repeat(64) };
describe('Family live authorization transport', () => {
  it('refuses non-loopback cleartext origins before reading a credential', () => {
    expect(() => module.createFamilyAuthorizationVerifier({ gatewayOrigin: 'http://gateway.example.invalid', credential: async () => 'fixture-only-service-credential' })).toThrow('FAMILY_AUTHORIZATION_UNAVAILABLE');
  });
  it('accepts only the existing explicitly pinned private Family peer', async () => {
    for (const [gatewayOrigin, privateFederationOrigin] of [
      ['http://family:8790', undefined], ['http://family:8790', 'http://family:8791'],
      ['http://family:8791', 'http://family:8791'], ['http://external.invalid', 'http://external.invalid'],
    ]) expect(() => module.createFamilyAuthorizationVerifier({ gatewayOrigin:gatewayOrigin!, privateFederationOrigin, credential:async()=>'fixture-only-service-credential' })).toThrow();
    let destination='';
    const verify=module.createFamilyAuthorizationVerifier({gatewayOrigin:'http://family:8790',privateFederationOrigin:'http://family:8790',credential:async()=>'fixture-only-service-credential',fetch:async(url,init)=>{destination=String(url);expect(init?.redirect).toBe('error');return Response.json({verified:true});}});
    expect(await verify(grant)).toEqual({verified:true});
    expect(destination).toBe('http://family:8790/api/v1/federation/work-authorizations/verify');
  });
  it('loads only an explicitly configured owner-only fixture credential file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'canvas-credential-fixture-'));
    const path = join(directory, 'service.credential');
    try {
      await writeFile(path, 'fixture-only-service-credential\n', { mode: 0o600 });
      expect(await module.readProtectedFamilyCredential(path)).toBe('fixture-only-service-credential');
      await chmod(path, 0o644);
      await expect(module.readProtectedFamilyCredential(path)).rejects.toThrow('FAMILY_AUTHORIZATION_UNAVAILABLE');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it('sends fixture credentials only to the configured Gateway without following redirects', async () => {
    let request: Request | undefined;
    const verify = module.createFamilyAuthorizationVerifier({ gatewayOrigin: 'http://127.0.0.1:8790', credential: async () => 'fixture-only-service-credential', fetch: async (url, init) => { request = new Request(url, init); return Response.json({ fixture: true }); } });
    expect(await verify(grant)).toEqual({ fixture: true });
    expect(request?.url).toBe('http://127.0.0.1:8790/api/v1/federation/work-authorizations/verify');
    expect(request?.headers.get('authorization')).toBe('Bearer fixture-only-service-credential');
    expect(request?.redirect).toBe('error');
    expect(await request?.json()).toEqual(grant);
  });
  it('fails closed without a credential or after an upstream denial', async () => {
    let calls = 0;
    const options = { gatewayOrigin: 'http://127.0.0.1:8790', credential: async () => '', fetch: async () => { calls++; return new Response('private upstream detail', { status: 403 }); } };
    await expect(module.createFamilyAuthorizationVerifier(options)(grant)).rejects.toThrow('FAMILY_AUTHORIZATION_UNAVAILABLE');
    expect(calls).toBe(0);
    await expect(module.createFamilyAuthorizationVerifier({ ...options, credential: async () => 'fixture-only-service-credential' })(grant)).rejects.toThrow('FAMILY_AUTHORIZATION_DENIED');
  });
});
