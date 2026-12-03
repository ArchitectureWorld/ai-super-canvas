import {expect,it} from 'vitest';
import * as core from './index';
it('exports the single-source project transfer consumer schemas',()=>{
 expect(core).toHaveProperty('projectTransferPrepareRequestSchema');
 expect(core).toHaveProperty('projectTransferSnapshotSchema');
});
