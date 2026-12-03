import type { Metadata } from 'next';
import './globals.css';
import {themeBootstrap} from '../lib/theme';

export const metadata: Metadata = {
  title: 'AI Super Canvas · 工作平台',
  description: '可回写的 AI 协作工作台交互纵切。',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{__html:themeBootstrap}} /></head>
      <body>{children}</body>
    </html>
  );
}
