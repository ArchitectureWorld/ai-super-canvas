import {afterEach,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {getProcessIntegrationHandlers} from './process-integrations';
import {processIntegrationUnavailable} from './process-integration-handlers';
afterEach(()=>vi.unstubAllEnvs());
it('keeps the integration unavailable when any fixed service configuration is absent',()=>{
 vi.stubEnv('ME_INTEGRATION_ORIGIN',undefined);
 expect(()=>getProcessIntegrationHandlers()).toThrow('PROCESS_INTEGRATION_UNAVAILABLE');
});
it('returns a generic no-store unavailable response without configuration paths or secrets',async()=>{
 const response=processIntegrationUnavailable();
 expect(response.status).toBe(503);expect(response.headers.get('Cache-Control')).toBe('no-store');
 expect(await response.json()).toEqual({error:'UNAVAILABLE'});
});
