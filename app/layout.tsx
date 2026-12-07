import './globals.css';
import './interface.css';
import './summit-theme.css';
import 'katex/dist/katex.min.css';
export const metadata = { title: '数学错题本 · 勇攀知识高峰', applicationName: 'math-error-notebook', description: '柔和晨雾奶白学术工作台，本地保存原图，对照查看数学错因分析，勇攀知识高峰' };
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
