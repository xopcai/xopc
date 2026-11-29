import { useMemo } from 'react';

import type { ChatMessages } from '@/i18n/messages';

export function useMessageStepLabels(chat: ChatMessages, enabled: boolean) {
  const toolLabels = useMemo(
    () => (enabled ? { input: chat.toolInput, output: chat.toolOutput, noOutput: chat.noOutput } : null),
    [enabled, chat.toolInput, chat.toolOutput, chat.noOutput],
  );

  const stepLabels = useMemo(
    () =>
      enabled
        ? {
            thoughts: chat.thoughts,
            thoughtsStreaming: chat.thoughtsStreaming,
            workLogTitle: chat.workLogTitle,
            workLogRunning: chat.workLogRunning,
            workLogComplete: chat.workLogComplete,
            workLogPartial: chat.workLogPartial,
            workLogFailed: chat.workLogFailed,
            searchedWeb: chat.stepSearchedWeb,
            searchedMemory: chat.stepSearchedMemory,
            searchedCode: chat.stepSearchedCode,
            searched: chat.stepSearched,
            readFile: chat.stepReadFile,
            stepDetails: chat.stepDetails,
            runCommand: chat.stepRunCommand,
            listDirectory: chat.stepListDirectory,
            writeFile: chat.stepWriteFile,
            editFile: chat.stepEditFile,
            openUrl: chat.stepOpenUrl,
            fetchUrl: chat.stepFetchUrl,
            unknownTool: chat.stepUnknownTool,
            rawThinking: chat.rawThinking,
            toolError: chat.toolError,
            toolActivity: chat.toolActivity,
            memoryActivity: chat.memoryActivity,
          }
        : null,
    [
      enabled,
      chat.thoughts,
      chat.thoughtsStreaming,
      chat.workLogTitle,
      chat.workLogRunning,
      chat.workLogComplete,
      chat.workLogPartial,
      chat.workLogFailed,
      chat.stepSearchedWeb,
      chat.stepSearchedMemory,
      chat.stepSearchedCode,
      chat.stepSearched,
      chat.stepReadFile,
      chat.stepDetails,
      chat.stepRunCommand,
      chat.stepListDirectory,
      chat.stepWriteFile,
      chat.stepEditFile,
      chat.stepOpenUrl,
      chat.stepFetchUrl,
      chat.stepUnknownTool,
      chat.rawThinking,
      chat.toolError,
      chat.toolActivity,
      chat.memoryActivity,
    ],
  );

  const clusterLabels = useMemo(
    () => (enabled ? { ing: chat.stepsClusterIng } : null),
    [enabled, chat.stepsClusterIng],
  );

  const cardLabels = useMemo(
    () => (enabled ? chat.toolCard : null),
    [enabled, chat.toolCard],
  );

  return { toolLabels, stepLabels, clusterLabels, cardLabels };
}
