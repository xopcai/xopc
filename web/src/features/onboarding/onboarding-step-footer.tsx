import { ArrowLeft, ArrowRight, Loader2, Plus, ShieldCheck } from 'lucide-react';

import { Button } from '@/components/ui/button';
import type { WorkDiscoveryProcessingTarget } from '@/features/work-discovery/api';

import type {
  CreatedOnboardingProject,
  OnboardingStep,
  ProjectView,
  UnderstandView,
} from './onboarding-understanding-meta';

export function OnboardingStepFooter({
  zh,
  step,
  understandView,
  projectView,
  processingTarget,
  understandLaunching,
  understandConfirming,
  selectedLocalCount,
  selectedFolderCount,
  selectedExternalCount,
  projectsCreating,
  createdProjects,
  connectedExternalCount,
  onSkipToProjects,
  onStartLearning,
  onCancelAnalyzing,
  onConfirmFinish,
  onConfirmGoProjects,
  onBackToUnderstand,
  onSkipToChat,
  onLaunchProjectCreation,
  onAddMoreProjects,
  onOpenProjectChat,
}: {
  zh: boolean;
  step: OnboardingStep;
  understandView: UnderstandView;
  projectView: ProjectView;
  processingTarget: WorkDiscoveryProcessingTarget | null;
  understandLaunching: boolean;
  understandConfirming: boolean;
  selectedLocalCount: number;
  selectedFolderCount: number;
  selectedExternalCount: number;
  projectsCreating: boolean;
  createdProjects: CreatedOnboardingProject[];
  connectedExternalCount: number;
  onSkipToProjects: () => void;
  onStartLearning: () => void;
  onCancelAnalyzing: () => void;
  onConfirmFinish: () => void;
  onConfirmGoProjects: () => void;
  onBackToUnderstand: () => void;
  onSkipToChat: () => void;
  onLaunchProjectCreation: () => void;
  onAddMoreProjects: () => void;
  onOpenProjectChat: (projectId: string) => void;
}) {
  const primaryProject = createdProjects[0]?.project;

  return (
    <footer className="shrink-0 border-t border-edge-subtle/75 bg-surface-base/80 px-5 py-3.5 backdrop-blur-xl sm:px-8">
      <div className="mx-auto flex w-full max-w-[34rem] items-center justify-between gap-3">
        {step === 'understand' && understandView === 'select' ? (
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={onSkipToProjects}
              className="h-9 rounded-full px-3 text-xs text-fg-muted hover:text-fg"
            >
              {zh ? '跳过' : 'Skip'}
            </Button>
            <div className="flex items-center gap-3">
              <span className="hidden items-center gap-1 text-[11px] text-fg-subtle sm:inline-flex">
                <ShieldCheck className="size-3.5 opacity-75" aria-hidden />
                <span>
                  {processingTarget?.remoteModel
                    ? (zh ? `${processingTarget.provider} 脱敏提炼` : `Redacted · ${processingTarget.provider}`)
                    : (zh ? '本机离线' : 'Local only')}
                </span>
              </span>
              <Button
                type="button"
                disabled={understandLaunching}
                onClick={onStartLearning}
                className="h-9 gap-1.5 rounded-full px-5 text-[13px] font-medium transition-transform duration-150 active:scale-[0.98]"
              >
                <span>
                  {selectedLocalCount > 0
                    ? (zh ? '开始认识我' : 'Start learning')
                    : (zh ? '下一步' : 'Continue')}
                </span>
                <ArrowRight className="size-3.5" aria-hidden />
              </Button>
            </div>
          </>
        ) : null}

        {step === 'understand' && understandView === 'analyzing' ? (
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={onCancelAnalyzing}
              className="h-9 rounded-full px-3 text-xs text-fg-muted hover:text-fg"
            >
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button
              type="button"
              onClick={onSkipToProjects}
              className="h-9 gap-1.5 rounded-full px-5 text-[13px] font-medium transition-transform duration-150 active:scale-[0.98]"
            >
              <span>{zh ? '下一步：工作项目' : 'Next: Projects'}</span>
              <ArrowRight className="size-3.5" aria-hidden />
            </Button>
          </>
        ) : null}

        {step === 'understand' && understandView === 'reveal' ? (
          <>
            <Button
              type="button"
              variant="ghost"
              disabled={understandConfirming}
              onClick={onConfirmFinish}
              className="h-9 rounded-full px-3 text-xs text-fg-muted hover:text-fg"
            >
              {zh ? '保存并进入' : 'Save & finish'}
            </Button>
            <Button
              type="button"
              disabled={understandConfirming}
              onClick={onConfirmGoProjects}
              className="h-9 gap-1.5 rounded-full px-5 text-[13px] font-medium transition-transform duration-150 active:scale-[0.98]"
            >
              <span>{zh ? '下一步：工作项目' : 'Save & choose projects'}</span>
              <ArrowRight className="size-3.5" aria-hidden />
            </Button>
          </>
        ) : null}

        {step === 'projects' && projectView === 'select' ? (
          <>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                onClick={onBackToUnderstand}
                className="h-9 gap-1 rounded-full px-2.5 text-xs text-fg-muted hover:text-fg"
              >
                <ArrowLeft className="size-3.5" aria-hidden />
                <span>{zh ? '上一步' : 'Back'}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={onSkipToChat}
                className="h-9 rounded-full px-3 text-xs text-fg-muted hover:text-fg"
              >
                {zh ? '跳过' : 'Skip'}
              </Button>
            </div>
            <Button
              type="button"
              disabled={projectsCreating || (selectedFolderCount === 0 && selectedExternalCount === 0)}
              onClick={onLaunchProjectCreation}
              className="h-9 gap-1.5 rounded-full px-5 text-[13px] font-medium transition-transform duration-150 active:scale-[0.98]"
            >
              {projectsCreating ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  <span>{zh ? '配置中…' : 'Setting up…'}</span>
                </>
              ) : (
                <>
                  <span>
                    {selectedFolderCount > 0 && selectedExternalCount > 0
                      ? (zh ? '创建并接入智能体' : 'Create & connect')
                      : selectedFolderCount > 1
                        ? (zh ? `创建 ${selectedFolderCount} 个项目` : `Create ${selectedFolderCount} projects`)
                        : selectedFolderCount === 1
                          ? (zh ? '创建项目' : 'Create project')
                          : (zh ? `接入 ${selectedExternalCount} 个智能体` : `Connect ${selectedExternalCount} agent${selectedExternalCount > 1 ? 's' : ''}`)}
                  </span>
                  <ArrowRight className="size-3.5" aria-hidden />
                </>
              )}
            </Button>
          </>
        ) : null}

        {step === 'projects' && projectView === 'created' && (primaryProject || connectedExternalCount > 0) ? (
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={onAddMoreProjects}
              className="h-9 gap-1 rounded-full px-3 text-xs text-fg-muted hover:text-fg"
            >
              <Plus className="size-3.5" aria-hidden />
              <span>{zh ? '添加更多' : 'Add more'}</span>
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (primaryProject) onOpenProjectChat(primaryProject.id);
                else onSkipToChat();
              }}
              className="h-9 gap-1.5 rounded-full px-5 text-[13px] font-medium transition-transform duration-150 active:scale-[0.98]"
            >
              <span>
                {primaryProject
                  ? (createdProjects.length === 1
                    ? (zh ? `进入「${primaryProject.name}」对话` : `Open ${primaryProject.name}`)
                    : (zh ? '进入对话' : 'Open chat'))
                  : (zh ? '开始使用 XOPC' : 'Start using XOPC')}
              </span>
              <ArrowRight className="size-3.5" aria-hidden />
            </Button>
          </>
        ) : null}
      </div>
    </footer>
  );
}
