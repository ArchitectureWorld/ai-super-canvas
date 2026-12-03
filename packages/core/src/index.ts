export const CORE_PACKAGE_NAME = '@ai-super-canvas/core' as const;

export type RuntimeTarget = 'browser' | 'server';

export * from './agent-session';
export * from './federation/trusted-ingress';
export { codePointOffset } from './text-position';
export { projectGrowth } from './growth-projection';
export type {
  GrowthEdge,
  GrowthEdgeKind,
  GrowthNode,
  GrowthNodeKind,
  GrowthProjection,
} from './growth-projection';
export {
  addBranchMessage,
  createBranchFromSelection,
  createConclusionCard,
  createDemoWorkspace,
  createTextAnchor,
  currentTrunkContent,
  integrateConclusionCard,
  reviseTrunk,
  setBranchLifecycle,
  transitionBranch,
} from './workspace';
export type {
  Branch,
  BranchLifecycle,
  BranchMessage,
  CardStatus,
  ConclusionCard,
  MessageAuthor,
  TextAnchor,
  TrunkRevision,
  WorkspaceEvent,
  WorkspaceState,
} from './workspace';
export { actorContextSchema as familyActorContextSchema, familyWorkToCanvasSchema, createExecutionLinkRequestSchema, canvasWorkflowIntegrationResponseSchema } from './integrations/family-vendor/integrations';
export type { FamilyWorkToCanvas } from './integrations/family-vendor/integrations';
export { canonicalIntegrationJson, workAuthorizationVerifyRequestSchema, workAuthorizationVerificationSchema } from './integrations/family-vendor/workAuthorization';
export type { WorkAuthorizationVerifyRequest, WorkAuthorizationVerification } from './integrations/family-vendor/workAuthorization';

export { canvasProcessSnapshotSchema, type CanvasProcessSnapshot } from './integrations/family-vendor/processSource';

export { federationAgentListV1Schema } from "./integrations/family-vendor/federation";
export { reviewCommandSchema, reviewIntentRequestSchema, processScopeAuthorizationSchema, type ReviewCommand, type ProcessScopeAuthorization } from "./integrations/family-vendor/reviewCommand";

export { codeStructureAnchorSchema,scopedGraphSliceSchema,processImportReceiptSchema,reviewReceiptSchema,type ScopedGraphSlice } from "./integrations/family-vendor/graphSlice";

export {chatWorkConversionSchema} from './integrations/family-vendor/chatWork';

export {personalChatSchema,personalChatResponseSchema,personalChatListResponseSchema,createWorkFromPersonalChatResponseSchema} from './integrations/family-vendor/personalChats';
export type {PersonalChat} from './integrations/family-vendor/personalChats';

export {sourceMessageCanonical,sourceMessageText,matchesSourceSelection} from './source-message';

export {MAX_FILE_BYTES,MAX_ATTACHMENTS_PER_MESSAGE,ATTACHMENT_CHUNK_BYTES,attachmentRefSchema,attachmentPublicMetadataSchema,attachmentUploadCreateRequestSchema,attachmentUploadCreateResponseSchema,attachmentChunkResponseSchema,attachmentCompleteRequestSchema,attachmentCompleteResponseSchema} from './integrations/family-vendor/chatWork';
export type {AttachmentPublicMetadata,AttachmentUploadCreateRequest,AttachmentUploadCreateResponse,AttachmentChunkResponse,AttachmentCompleteRequest,AttachmentCompleteResponse} from './integrations/family-vendor/chatWork';

export {canvasProcessScanManifestSchema,canvasProcessScanPageSchema,canvasProcessScanProgressSchema,canvasProcessScanCompleteReceiptSchema,canvasProcessScanReceiptSchema,processScanCursorInput,processScanPayloadCanonical} from './integrations/family-vendor/processScan';
export type {CanvasProcessScanManifest,CanvasProcessScanPage,CanvasProcessScanProgress,CanvasProcessScanCompleteReceipt,CanvasProcessScanReceipt} from './integrations/family-vendor/processScan';

export {projectOverviewRequestSchema,projectOverviewResponseSchema,PROJECT_OVERVIEW_PROTOCOL_VERSION} from './integrations/family-vendor/projectOverview';
export type {ProjectOverview} from './integrations/family-vendor/projectOverview';

export {projectTransferPrepareRequestSchema,projectTransferFinalizeRequestSchema,projectTransferReadRequestSchema,projectTransferSnapshotSchema,projectTransferMemberDirectorySchema,projectTransferRefSchema} from './integrations/family-vendor/projectTransfer';
export type {ProjectTransferPrepareRequest,ProjectTransferFinalizeRequest,ProjectTransferReadRequest,ProjectTransferSnapshot} from './integrations/family-vendor/projectTransfer';

export {codePrepareRequestSchema,codePreparedArtifactSchema,codePublishRequestSchema,codeImportReceiptSchema,codeEvidenceRequestSchema,codeEvidenceResponseSchema} from './integrations/family-vendor/codeSource';
export type {CodePrepareRequest,CodePreparedArtifact,CodePublishRequest,CodeImportReceipt,CodeEvidenceRequest,CodeEvidenceResponse} from './integrations/family-vendor/codeSource';
export {codebaseSourceIdSchema,reviewSourceIdSchema} from './integrations/family-vendor/reviewCommand';
export {codeImportRequestSchema,codeSourceListRequestSchema,codeSourceListResponseSchema,type CodeSourceListResponse} from './integrations/code-source';

export * from './structured-document';

export * from './integrations/family-vendor/documentSource';
export {documentStructureNodeSchema,documentStructureEdgeSchema,documentStructureSchema} from './integrations/family-vendor/graphSlice';
export type {DocumentStructureNode,DocumentStructureEdge,DocumentStructure} from './integrations/family-vendor/graphSlice';
export {canvasArtifactSourceIdSchema,documentRemovalAssessmentSchema} from './integrations/family-vendor/reviewCommand';

export * from "./rich-document-anchor";

export {whoReadCommandSchema,whoReadIntentRequestSchema,whoScopeAuthorizationSchema,scopedWhoGraphSliceSchema} from './integrations/family-vendor/who';
export type {WhoReadCommand,WhoReadIntentRequest,WhoScopeAuthorization,ScopedWhoGraphSlice} from './integrations/family-vendor/who';
