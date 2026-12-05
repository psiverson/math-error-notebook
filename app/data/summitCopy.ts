export type WorkbenchTab = 'analyze' | 'batch' | 'grading' | 'answers' | 'library' | 'stats' | 'labels';

export interface NavItemConfig {
  readonly id: WorkbenchTab;
  readonly label: string;
  readonly subtitle: string;
  readonly icon: string;
}

export const NAV_ITEMS: readonly NavItemConfig[] = [
  { id: 'analyze', label: '录入分析', subtitle: '单题精析', icon: '▲' },
  { id: 'batch', label: '批量导入', subtitle: '整页切题', icon: '⊞' },
  { id: 'grading', label: '自动改作业', subtitle: '作业与整卷批改', icon: '✓' },
  { id: 'answers', label: '老师答案库', subtitle: '参考答案', icon: '▤' },
  { id: 'library', label: '错题库', subtitle: '检索与组卷', icon: '◈' },
  { id: 'stats', label: '学情统计', subtitle: '分布统计', icon: '◔' },
  { id: 'labels', label: '分类与标签', subtitle: '分类标准', icon: '⌘' },
] as const;

export const SUMMIT_BRAND = {
  title: '数学错题本',
  subtitle: '初中数学',
  heroTitle: '勇攀知识高峰',
  heroSubtitle: '初中数学 · 错题智能解析',
  emptySteps: [
    { step: '01', label: '上传', kind: 'upload' as const },
    { step: '02', label: '诊断', kind: 'diagnose' as const },
    { step: '03', label: '收录', kind: 'collect' as const },
  ],
} as const;
