import './globals.css';
import './interface.css';
import './summit-theme.css';
import 'katex/dist/katex.min.css';

export const metadata = {
  title: '数学错题本 · 勇攀知识高峰',
  applicationName: 'math-error-notebook',
  description: '初中数学错题整理、AI 智能解析与知识沉淀工作台',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
