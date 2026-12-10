## SQLite 方言要点

- 中文或包含特殊字符的表名、列名统一使用双引号引用（如 `SELECT "部门", SUM("金额") FROM "销售明细"`），字符串字面量使用单引号。
- 日期与时间戳已统一为 ISO 文本（`YYYY-MM-DD` 或 `YYYY-MM-DD HH:MM:SS`），请用 `substr(...)`、`strftime(...)` 或直接字符串范围比较。
- 若列注释提示“原格式为百分比，已存为小数”或货币/千分位已清洗为数值，计算指标与展示口径时请按数值语义正确换算。
- {{sqliteComplexExcelHint}}
