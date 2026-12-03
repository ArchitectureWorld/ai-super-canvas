import {expect,it} from 'vitest';
import {AuthorizationError,ActiveRunConflictError,CommandPayloadConflictError} from '@ai-super-canvas/db';
import {workbenchError} from './workbench-handlers';
it('returns immediate forbidden after service final ACL rejection without private error details',async()=>{const response=workbenchError(new AuthorizationError());expect(response.status).toBe(403);expect(await response.json()).toEqual({error:'FORBIDDEN'});});
it('returns conflict for same-Session activity and semantic cancellation payload reuse',async()=>{for(const error of [new ActiveRunConflictError('PRIVATE_SESSION'),new CommandPayloadConflictError('PRIVATE_COMMAND')]){const response=workbenchError(error);expect(response.status).toBe(409);expect(await response.json()).toEqual({error:'CONFLICT'});}});
