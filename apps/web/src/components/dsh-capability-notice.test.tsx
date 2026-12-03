import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {DshCapabilityNotice} from './dsh-capability-notice';

it('discloses text-only execution and unavailable capabilities for the DSH session',()=>{
  const markup=renderToStaticMarkup(<DshCapabilityNotice isDsh={true}/>);
  expect(markup).toContain('role="note"');
  expect(markup).toContain('文本对话');
  expect(markup).toContain('暂不支持工具执行');
  expect(markup).toContain('取消');
  expect(markup).toContain('fork/分支');
  expect(markup).toContain('流式展示');
  expect(markup).toContain('仅返回最终结果');
  expect(markup).toContain('不会自动重新执行');
});
it('does not attach DSH limitations to Hermes or an unidentified session',()=>{
  expect(renderToStaticMarkup(<DshCapabilityNotice isDsh={false}/>)).toBe('');
});
it('describes opt-in cancellation without promising terminal cancellation',()=>{
 const markup=renderToStaticMarkup(<DshCapabilityNotice isDsh={true} canCancel={true}/>);
 expect(markup).toContain('可请求停止');expect(markup).toContain('等待运行终态');expect(markup).not.toContain('暂不支持取消');
});
