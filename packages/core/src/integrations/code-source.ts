import {z} from 'zod';
import {codePrepareRequestSchema} from './family-vendor/codeSource';
import {codebaseSourceIdSchema} from './family-vendor/reviewCommand';
export const codeImportRequestSchema=codePrepareRequestSchema;
export const codeSourceListRequestSchema=z.object({protocolVersion:z.literal(1),workflowId:z.uuid()}).strict();
export const codeSourceListResponseSchema=codeSourceListRequestSchema.extend({sources:z.array(z.object({sourceId:codebaseSourceIdSchema,label:z.string().min(1).max(120)}).strict()).max(1000)}).strict();
export type CodeSourceListResponse=z.infer<typeof codeSourceListResponseSchema>;
