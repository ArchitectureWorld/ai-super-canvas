import type {WorkbenchCookieNames,WorkbenchAuthDiagnostic} from './workbench-auth-diagnostics';
export interface WorkbenchRequestDiagnostic extends Partial<WorkbenchCookieNames>{authFailure?:WorkbenchAuthDiagnostic;requestId:string;action:string;phase:string;status:number;elapsedMs:number;errorKind?:string;databaseCode?:string;workHash?:string}
/** Deliberately excludes bodies, URLs, actor identifiers, headers, cookies and raw exceptions. */
export function recordWorkbenchRequest(d:WorkbenchRequestDiagnostic){console.info(JSON.stringify({event:'canvas_workbench_request',...d}));}
