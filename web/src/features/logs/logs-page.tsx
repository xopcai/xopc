import { useLogsPage } from '@/features/logs/hooks/use-logs-page';
import { LogsErrorSummarySection } from '@/features/logs/logs-error-summary-section';
import { LogsDetailDrawer } from '@/features/logs/logs-detail-drawer';
import { LogsFilesDialog } from '@/features/logs/logs-files-dialog';
import { LogsFiltersDialog } from '@/features/logs/logs-filters-dialog';
import { LogsFiltersSection } from '@/features/logs/logs-filters-section';
import { LogsListSection } from '@/features/logs/logs-list-section';
import { LogsNoToken } from '@/features/logs/logs-no-token';
import { LogsPageHeader } from '@/features/logs/logs-page-header';
import { LogsStatsPopover } from '@/features/logs/logs-stats-popover';
import { SettingsPageFrame } from '@/features/settings/settings-page-layout';
import { useLocaleStore } from '@/stores/locale-store';

export function LogsPage() {
  const language = useLocaleStore((s) => s.language);
  const {
    L,
    hasToken,
    logs,
    loading,
    loadingMore,
    error,
    hasMore,
    searchInput,
    setSearchInput,
    selectedLevels,
    moduleFilter,
    setModuleFilter,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    modules,
    files,
    stats,
    selectedLog,
    setSelectedLog,
    filesOpen,
    setFilesOpen,
    filtersOpen,
    setFiltersOpen,
    logDir,
    autoRefresh,
    setAutoRefresh,
    copiedDetail,
    setCopiedDetail,
    hasActiveFilters,
    activeFilterCount,
    clearFilters,
    toggleDialogLevel,
    handleLoadMore,
    refreshAll,
    levelSegment,
    handleLevelSegment,
    filterByRequestId,
    filterByTranscriptId,
    filterByErrorSummary,
    openChatForSession,
    errorSummary,
    errorSummaryLoading,
  } = useLogsPage(language);

  if (!hasToken) {
    return <LogsNoToken L={L} />;
  }

  return (
    <SettingsPageFrame gap="gap-6">
      <LogsPageHeader
        L={L}
        autoRefresh={autoRefresh}
        onAutoRefreshChange={setAutoRefresh}
        fileCount={files.length}
        onOpenFiles={() => setFilesOpen(true)}
        loading={loading}
        onRefreshAll={refreshAll}
        logs={logs}
      />

      {error ? (
        <div
          className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger"
          role="alert"
        >
          {error}
        </div>
      ) : null}

      {stats ? <LogsStatsPopover L={L} stats={stats} /> : null}

      <LogsErrorSummarySection
        L={L}
        items={errorSummary}
        loading={errorSummaryLoading}
        onSelectItem={filterByErrorSummary}
      />

      <LogsFiltersSection
        L={L}
        levelSegment={levelSegment}
        onLevelSegment={handleLevelSegment}
        searchInput={searchInput}
        onSearchInputChange={setSearchInput}
        moduleFilter={moduleFilter}
        onModuleFilterChange={setModuleFilter}
        modules={modules}
        onOpenFilters={() => setFiltersOpen(true)}
        activeFilterCount={activeFilterCount}
        hasActiveFilters={hasActiveFilters}
        onClearFilters={clearFilters}
        autoRefresh={autoRefresh}
      />

      <LogsListSection
        L={L}
        logs={logs}
        loading={loading}
        loadingMore={loadingMore}
        hasMore={hasMore}
        error={error}
        onSelectLog={setSelectedLog}
        onLoadMore={handleLoadMore}
        onRefreshAll={refreshAll}
        onFilterByRequestId={filterByRequestId}
      />

      <LogsFiltersDialog
        L={L}
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        dateFrom={dateFrom}
        onDateFromChange={setDateFrom}
        dateTo={dateTo}
        onDateToChange={setDateTo}
        selectedLevels={selectedLevels}
        onToggleLevel={toggleDialogLevel}
      />

      <LogsDetailDrawer
        L={L}
        log={selectedLog}
        onClose={() => setSelectedLog(null)}
        copiedDetail={copiedDetail}
        onCopiedMessage={() => setCopiedDetail('message')}
        onCopiedJson={() => setCopiedDetail('json')}
        onFilterByRequestId={filterByRequestId}
        onFilterByTranscriptId={filterByTranscriptId}
        onOpenChat={openChatForSession}
      />

      <LogsFilesDialog L={L} open={filesOpen} onOpenChange={setFilesOpen} files={files} logDir={logDir} />
    </SettingsPageFrame>
  );
}
