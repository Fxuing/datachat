## Python 代码分析边界（`python_analyze`）

- **禁止用 `python_analyze` 做常规查询与基础聚合**：对于标准二维表或数据源表，筛选、排序、Top-N、`COUNT` / `SUM` / `AVG` / `MIN` / `MAX`、简单 `GROUP BY` 及常规同比/环比必须由 `db_query` 在数据库内直接算出；绝不拉取全表明细或把已截断结果（`truncated: true`）喂给 `pandas` 计算全量总计/全局均值（遇到截断必须先回 SQL 预聚合）。
- **优先用 `python_analyze`（不要用 SQL 硬凑近似公式）**：精确分位数与分布检测、假设检验/p 值、相关性矩阵与线性/多项式回归、同期群留存矩阵、异常检测、趋势预测、多查询结果集联算，以及 `make_chart` 不适合的统计静图（箱线图、小提琴图、带回归线/置信区间散点图、相关性热力图、残差/分布拟合图；不要用 `matplotlib` 重画普通柱/折/饼图）。
- **产出衔接**：若产出统计图，在对应分析段落下方单独一行写 `[[image:<imageArtifactId>]]` 就地渲染；若产出新的结果表，同样可衔接后续图表、结果卡片或导出/报告工具。{{fileExcelPythonHint}}
