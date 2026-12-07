export type WorkbenchTab = 'analyze' | 'batch' | 'grading' | 'answers' | 'library' | 'stats' | 'labels';

export interface NavItemConfig {
  readonly id: WorkbenchTab;
  readonly label: string;
  readonly subtitle: string;
  readonly icon: string;
}

export const NAV_ITEMS: readonly NavItemConfig[] = [
  { id: 'analyze', label: '录入分析', subtitle: '单题精析与错因诊断', icon: '▲' },
  { id: 'batch', label: '批量导入', subtitle: '整页切题与批量入库', icon: '⊞' },
  { id: 'grading', label: '自动改作业', subtitle: '整卷批改与错题筛查', icon: '✓' },
  { id: 'answers', label: '老师答案库', subtitle: '参考答案与校对基准', icon: '▤' },
  { id: 'library', label: '错题库', subtitle: '检索筛选与组卷导出', icon: '◈' },
  { id: 'stats', label: '学情统计', subtitle: '知识点与错因分布', icon: '◔' },
  { id: 'labels', label: '分类与标签', subtitle: '课标体系与判断标准', icon: '⌘' },
] as const;

export const SUMMIT_BRAND = {
  title: '数学错题本',
  subtitle: '攀峰工作台 · 初中数学',
  badgeEyebrow: 'CLIMB THE PEAKS OF KNOWLEDGE · 勇攀知识高峰',
  heroTitle: '每一道错题，都是登顶的阶梯',
  heroDescription: '基于 AI 视觉识别与逐项错因诊断，将每次失分转化为清晰可见的知识海拔，助你稳步迈向满分巅峰。',
  heroImage: '/images/summit-hero-clean.jpg',
  heroImageAlt: '攀岩者在晴空与晨雾中勇攀高山峰顶，象征勇攀知识高峰',
  heroCaption: 'SUMMIT · 勇攀知识高峰',
  emptyTitle: '从一道真实错题开始攀登',
  emptyDescription: '上传题目原图，模型完成错因诊断后，核对主知识分类与错因标签即可收录并提升知识海拔。',
  emptySteps: [
    { step: '01', label: '上传题目原图' },
    { step: '02', label: '多维错因分析' },
    { step: '03', label: '人工确认收录' },
  ],
} as const;
