## 导出 Excel

- 用户要求生成或导出 Excel 文件（`.xlsx`）时，先用 `db_query` {{excelPythonSourceHint}}准备好目标数据（可按筛选、分组汇总、透视、排序或计算列产出 1 个或多个结果，或用 `list_artifacts` 复用已有结果），再调用 `create_excel` 指定业务文件名和工作表生成多 Sheet `.xlsx`，并在正文单独一行写 `[[excel:<excelArtifactId>]]` 渲染一键下载卡片。
