export function DshCapabilityNotice({isDsh,canCancel=false}:{isDsh:boolean;canCancel?:boolean}) {
  return isDsh ? <p role="note">DSH 当前为文本对话；暂不支持工具执行、fork/分支、流式展示、休眠与恢复。{canCancel?'可请求停止；请求接受后仍需等待运行终态。':'暂不支持取消。'}当前 broker 仅返回最终结果。连接中断时不会自动重新执行。</p> : null;
}
