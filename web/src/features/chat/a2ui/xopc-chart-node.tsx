import { ChartSpecError, parseChartSpec, type ChartSpec } from '@xopcai/chart-spec';
import { AlertCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { ChartCanvas } from '@/components/charts/chart-canvas';

import {
  resolveA2uiValue,
  type A2uiComponentRecord,
  type A2uiJsonValue,
} from './processor';

export interface A2uiXopcChartNodeProps {
  node: A2uiComponentRecord;
  dataModel: A2uiJsonValue;
  scopePath?: string;
  language: 'en' | 'zh';
}

type ParsedChartResult =
  | { spec: ChartSpec; error?: undefined }
  | { spec?: undefined; error: string };

/**
 * Renders an A2UI `XopcChart` node by resolving `node.spec` (inline object, JSON string,
 * or `@path` / `path` data binding), validating via `parseChartSpec`, and delegating to
 * `<ChartCanvas />` with a graceful fallback if the spec or renderer fails.
 */
export function A2uiXopcChartNode({
  node,
  dataModel,
  scopePath,
  language,
}: A2uiXopcChartNodeProps) {
  const [renderFailed, setRenderFailed] = useState(false);

  const resolvedSpec = resolveA2uiValue(node.spec, dataModel, scopePath);
  const serializedSpec = useMemo(() => {
    if (resolvedSpec === undefined || resolvedSpec === null) return null;
    if (typeof resolvedSpec === 'string') return resolvedSpec;
    try {
      return JSON.stringify(resolvedSpec);
    } catch {
      return null;
    }
  }, [resolvedSpec]);

  useEffect(() => {
    setRenderFailed(false);
  }, [serializedSpec]);

  const parsed = useMemo<ParsedChartResult>(() => {
    if (!serializedSpec) {
      return {
        error: language === 'zh' ? '缺少图表配置' : 'Missing chart specification',
      };
    }
    try {
      return { spec: parseChartSpec(serializedSpec) };
    } catch (error) {
      if (error instanceof ChartSpecError) {
        return { error: `${error.path}: ${error.code}` };
      }
      return {
        error: language === 'zh' ? '图表配置格式无效' : 'Invalid chart specification',
      };
    }
  }, [serializedSpec, language]);

  const handleError = useCallback(() => {
    setRenderFailed(true);
  }, []);

  if (parsed.error || !parsed.spec) {
    return (
      <div
        role="status"
        data-a2ui-component="XopcChart"
        data-a2ui-chart-error="true"
        className="flex items-start gap-2 rounded-lg border border-dashed border-edge bg-surface-inset px-3 py-2 text-xs text-fg-muted"
      >
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span className="wrap-anywhere">
          {language === 'zh'
            ? `图表配置无效，无法渲染（${parsed.error ?? '未知错误'}）`
            : `Chart unavailable: invalid specification (${parsed.error ?? 'unknown error'})`}
        </span>
      </div>
    );
  }

  const { spec } = parsed;

  return (
    <figure
      data-a2ui-component="XopcChart"
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-edge-subtle bg-surface-grouped/40"
    >
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-edge-subtle px-3.5 py-2.5">
        <span className="wrap-anywhere text-sm font-medium text-fg">{spec.title}</span>
        {spec.dataKind === 'example' ? (
          <span className="rounded-full border border-edge-subtle bg-surface-panel px-2 py-0.5 text-[11px] font-medium text-fg-muted">
            {language === 'zh' ? '示例数据' : 'Example'}
          </span>
        ) : null}
      </figcaption>
      {renderFailed ? (
        <div
          role="status"
          data-a2ui-chart-render-error="true"
          className="flex items-center justify-between gap-2 px-3.5 py-4 text-xs text-fg-muted"
        >
          <span>
            {language === 'zh' ? '图表渲染失败，请重试。' : 'Chart failed to render.'}
          </span>
          <button
            type="button"
            onClick={() => setRenderFailed(false)}
            className="min-h-8 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-accent"
          >
            {language === 'zh' ? '重试' : 'Retry'}
          </button>
        </div>
      ) : (
        <div className="p-2.5">
          <ChartCanvas spec={spec} onError={handleError} />
        </div>
      )}
      <p className="wrap-anywhere px-3.5 pb-2.5 text-xs text-fg-muted">{spec.summary}</p>
      {spec.sources && spec.sources.length > 0 ? (
        <p className="wrap-anywhere border-t border-edge-subtle px-3.5 py-2 text-[11px] text-fg-subtle">
          {language === 'zh' ? '数据来源' : 'Sources'}: {spec.sources.join(' · ')}
        </p>
      ) : null}
    </figure>
  );
}
