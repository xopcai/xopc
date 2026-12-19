---
name: data-analysis
description: Perform reproducible data profiling, cleaning, statistical analysis, and visually verified charting on CSV, Excel, JSON, SQLite, or Parquet datasets.
metadata:
  i18n:
    en:
      name: "Data Analysis"
      description: "Reproducible data profiling, metric computation, sanity assertions, and visually verified charts."
    zh-CN:
      name: "数据分析"
      description: "可复现的数据画像、统计计算、口径校验与图表视觉自检。"
---

# Data Analysis

Use this skill when analyzing structured datasets (CSV, TSV, XLSX, JSON, SQLite, Parquet, logs) or producing analytical tables, statistical summaries, and charts.

## 1. Profile Before Concluding

Never compute headlines blindly. Inspect the dataset first (via `read_media`, `read_file`, or a profiling script in `exec_command`):
- Row count, column names, inferred types, units, currency, and timezone/date range.
- Missing/null rates, duplicate keys, zero/negative values, test/refund/outlier records.
- Sample size and statistical power before claiming trends or significance.

## 2. Explicit Metric Definitions & Sanity Assertions

- Clean data reversibly (never overwrite the raw input file in place).
- State exact metric definitions, denominators, date boundaries, and exclusion rules (e.g. cancelled orders, refunds, internal accounts).
- Embed programmatic sanity assertions in your analysis script:
  - Row-count reconciliation before/after joins and filters.
  - Sum/percentage conservation checks (e.g. breakdown sums equal total).
  - Spot-check 2–3 edge records directly against the raw source.

## 3. Visual Chart Verification Loop

Code exiting with status `0` does **not** guarantee a readable chart. Whenever you render a static chart image (PNG/SVG via Matplotlib, Seaborn, Plotly, etc.):
1. Ensure CJK/Unicode fonts are configured when labels contain Chinese or non-ASCII text, and avoid cramped legends or truncated tick labels.
2. **Inspect every generated chart image with the `image` tool before delivery** to verify:
   - Axes, units, titles, and legends are legible with no overlap or clipping.
   - Data scale is honest (no misleading truncation or empty plot).
   - Numbers shown in the visual match the computed summary table.
3. If any visual defect appears, fix the plotting script, regenerate, and re-inspect once.

## 4. Concise, Reproducible Delivery

- Lead with key findings and concrete numbers (with units, denominators, and time ranges).
- State methodology, data quality caveats, and limitations clearly.
- Keep analysis scripts reproducible in the workspace and publish user-facing deliverables (charts, reports, cleaned outputs) with `publish_artifacts` when running in Tasks.
