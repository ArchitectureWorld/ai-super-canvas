'use client';
import {lifecyclePresentation,type RuntimeLifecycleView} from './runtime-lifecycle-view';
export function RuntimeLifecycleControls({view,scope,pending,activeRun,onChange,onResume}:{view:RuntimeLifecycleView;scope:'项目'|'当前会话';pending:boolean;activeRun:boolean;onChange(operation:'sleep'|'wake'):void;onResume?:()=>void}) {
 const presentation=lifecyclePresentation(view);
 return <section className="runtime-lifecycle-controls" aria-label={`${scope}运行资源`} data-runtime-state={view.state}>
  <p role="status">{presentation.label}</p>
  {view.state==='dormant'?<p>消息、来源和成果仍保留；恢复后可继续原会话。</p>:null}
  {view.state==='pending'||view.state==='restoring'||view.state==='reconciling'?<p>正在等待服务器确认，当前状态不会被当作已完成。</p>:null}
  {presentation.sleep?<button type="button" disabled={pending||activeRun} onClick={()=>onChange('sleep')}>休眠{scope}</button>:null}
  {presentation.wake?<button type="button" disabled={pending} onClick={()=>onChange('wake')}>恢复{scope}</button>:null}
  {onResume&&['pending','restoring','reconciling'].includes(view.state)?<button type="button" disabled={pending} onClick={onResume}>继续核实{scope}</button>:null}
  {activeRun&&presentation.sleep?<p>请先等待运行真实结束，再休眠。</p>:null}
 </section>;
}
