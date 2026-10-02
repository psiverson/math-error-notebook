/**
 * Knowledge topics for Shanghai's four-year junior secondary mathematics course.
 * This is a topic catalogue across the legacy and revised textbooks, not a
 * chapter-by-chapter syllabus for a particular grade or textbook edition.
 * Keep the original category IDs and names stable so saved problems retain their
 * classifications. More specific topics can be used as the primary category;
 * broader or supporting topics can be selected as related categories.
 */
export const KNOWLEDGE_CATEGORY_SEED_VERSION = '2026-10-02-v1';

export const defaultKnowledgeCategories = [
  ['rational', '有理数', '正负数、数轴、相反数、绝对值及有理数的比较和运算。'],
  ['equation', '方程', '方程及方程组的概念、解与应用；有对应的具体方程分类时优先使用具体分类。'],
  ['ratio', '比与比例', '比、比例、比例线段及其性质和应用；以相似图形为主要考点时优先使用相似。'],
  ['circle', '圆', '圆与扇形的周长和面积、弧与弦、圆的性质、圆的位置关系及圆与多边形。'],
  ['solid', '立体图形', '长方体等立体图形的认识、展开及相关长度、面积和体积问题。'],
  ['algebra', '整式分式', '代数式、整式和分式的概念、性质及运算；主要考查因式分解或分式方程时使用对应具体分类。'],
  ['inequality', '不等式', '不等式的性质、一元一次不等式及不等式组的解法和应用。'],
  ['parallel', '平行线', '相交线与平行线、平行线的判定和性质及相关角的关系。'],
  ['congruence', '三角形全等', '全等三角形的对应关系、判定、性质及证明和应用。'],
  ['radical', '二次根式', '二次根式的概念、性质、化简及四则运算；平方根、立方根与实数概念归入实数。'],
  ['quadratic-equation', '一元二次方程', '一元二次方程的概念、解法、根的判别式、根与系数关系及应用。'],
  ['linear-function', '一次函数', '一次函数的表达式、图像、性质及应用；主要考查正比例函数时使用正比例函数分类。'],
  ['inverse-function', '反比例函数', '反比例函数的表达式、图像、性质及与几何图形结合的应用。'],
  ['quadratic-function', '二次函数', '二次函数的表达式、图像、性质、最值及与方程和几何图形结合的应用。'],
  ['similarity', '相似', '相似图形与相似三角形的对应关系、判定、性质、比例线段及应用。'],
  ['trigonometry', '三角比', '锐角三角比、特殊角的三角比值、解直角三角形及应用。'],
  ['statistics', '概率统计', '随机事件、概率计算、数据整理与表示、平均数、中位数、众数及数据波动等。'],
  ['divisibility', '数的整除', '整数的整除、因数与倍数、素数与合数、分解素因数、公因数和公倍数；兼容沪教旧版相应内容。'],
  ['fractions-percent', '分数与百分数', '分数的意义、性质、比较和运算，分数与小数、百分数的互化及百分数应用；兼容沪教旧版相应内容。'],
  ['real-number', '实数', '平方根、立方根、无理数与实数、实数的比较和运算及近似计算。'],
  ['factorization', '因式分解', '提取公因式、公式法等因式分解方法及代数变形应用；整式的一般运算归入整式分式。'],
  ['linear-equation', '一元一次方程', '一元一次方程的概念、等式性质、解法及列方程解决实际问题。'],
  ['linear-system', '一次方程组', '二元及三元一次方程组的概念、代入消元、加减消元及应用。'],
  ['fractional-equation', '分式方程', '分式方程的解法、去分母、增根和检验及应用；分式运算归入整式分式。'],
  ['irrational-equation', '无理方程', '含未知数根式的方程、去根号、增根与检验；兼容沪教旧版相应内容。'],
  ['higher-equation', '高次方程与二次方程组', '可转化为一次或二次方程的特殊高次方程、二元二次方程组及应用；兼容沪教旧版相应内容。'],
  ['proportional-function', '正比例函数', '正比例函数的概念、表达式、图像、性质及应用，是一次函数的特殊情况。'],
  ['coordinates', '平面直角坐标系', '平面直角坐标系、点的坐标、坐标与图形、点之间的距离及简单应用。'],
  ['geometry-basics', '线段与角', '点、直线、射线和线段，线段中点、角的度量、角平分线、余角和补角等基本图形关系。'],
  ['triangle', '三角形', '三角形的边角关系、内角和、外角及基本线段；主要考查等腰、直角、全等或相似时使用对应具体分类。'],
  ['isosceles-triangle', '等腰三角形', '等腰和等边三角形的判定、性质、边角关系及三线合一等应用。'],
  ['right-triangle', '直角三角形与勾股定理', '直角三角形的性质、勾股定理及其逆定理；主要考查全等判定或三角比时使用对应具体分类。'],
  ['geometric-proof', '几何证明', '命题与证明、逆命题、逆定理、线段垂直平分线和角平分线等；以特定图形性质为考点时可关联该图形分类。'],
  ['polygon', '多边形', '多边形的概念、内角和与外角和、正多边形等；平行四边形及其特殊图形使用对应具体分类。'],
  ['parallelogram', '平行四边形', '平行四边形的判定、性质、边角和对角线关系及应用；主要考查矩形、菱形或正方形时使用对应具体分类。'],
  ['special-parallelogram', '矩形、菱形与正方形', '矩形、菱形和正方形的判定、性质、对角线、面积及综合应用。'],
  ['trapezoid', '梯形', '梯形与等腰梯形的性质、判定及三角形和梯形的中位线；兼容沪教旧版相应内容。'],
  ['transformation', '图形运动', '图形的平移、轴对称、旋转与中心对称，及运动中的对应点、线段和角。'],
  ['vectors', '平面向量', '平面向量的表示、加法、减法、实数与向量相乘及线性运算；兼容沪教旧版相应内容。'],
].map(([id, name, definition]) => ({ id, name, definition, builtIn: true }));
