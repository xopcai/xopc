import { Check, Loader2 } from 'lucide-react';
import type { CSSProperties } from 'react';

import { APP_CHROME_BAR_CLASS, APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { OnboardingLanguageSwitch } from '@/features/onboarding/onboarding-language-switch';
import { cn } from '@/lib/cn';
import { isElectronDarwin, isElectronWin32 } from '@/lib/electron-window-chrome';
import type { StoredLanguage } from '@/lib/storage';

import type { OnboardingStep } from './onboarding-understanding-meta';

export function OnboardingStepHeader({
  step,
  zh,
  language,
  understandRunning,
  understandReady,
  deepConfirmed,
  anyProjectUnderstandingRunning,
  allProjectsUnderstood,
  onStepChange,
  onLanguageChange,
}: {
  step: OnboardingStep;
  zh: boolean;
  language: StoredLanguage;
  understandRunning: boolean;
  understandReady: boolean;
  deepConfirmed: boolean;
  anyProjectUnderstandingRunning: boolean;
  allProjectsUnderstood: boolean;
  onStepChange: (step: OnboardingStep) => void;
  onLanguageChange: (language: StoredLanguage) => void;
}) {
  return (
    <header
      className={cn(
        'grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center px-5 sm:px-8',
        isElectronDarwin() ? `${APP_CHROME_BAR_CLASS} ${APP_CHROME_DRAG_CLASS} pl-[88px]` : '',
        isElectronWin32() ? `${APP_CHROME_BAR_CLASS} ${APP_CHROME_DRAG_CLASS} pr-[144px]` : '',
      )}
    >
      <div aria-hidden />
      <nav
        aria-label={zh ? '引导步骤' : 'Onboarding steps'}
        style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
        className={cn(
          'relative mx-auto grid w-[14.5rem] grid-cols-2 rounded-full border border-edge/80 bg-surface-panel/80 p-1 shadow-surface backdrop-blur-xl',
          APP_CHROME_NO_DRAG_CLASS,
        )}
      >
        <span
          aria-hidden
          className={cn(
            'xopc-segmented-thumb pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-full bg-fg shadow-xs',
            step === 'projects' ? 'translate-x-full' : 'translate-x-0',
          )}
        />
        <button
          type="button"
          onClick={() => onStepChange('understand')}
          className={cn(
            'relative z-10 flex items-center justify-center gap-1.5 rounded-full py-1 text-xs font-medium transition-colors duration-200',
            step === 'understand' ? 'text-surface-panel' : 'text-fg-muted hover:text-fg',
          )}
        >
          <span>{zh ? '认识你' : 'About You'}</span>
          {understandRunning ? (
            <Loader2 className={cn('size-3 animate-spin', step === 'understand' ? 'text-surface-panel/85' : 'text-accent-fg')} aria-hidden />
          ) : understandReady || deepConfirmed ? (
            <Check className={cn('size-3', step === 'understand' ? 'text-surface-panel' : 'text-success')} aria-hidden />
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => onStepChange('projects')}
          className={cn(
            'relative z-10 flex items-center justify-center gap-1.5 rounded-full py-1 text-xs font-medium transition-colors duration-200',
            step === 'projects' ? 'text-surface-panel' : 'text-fg-muted hover:text-fg',
          )}
        >
          <span>{zh ? '工作项目' : 'Projects'}</span>
          {anyProjectUnderstandingRunning ? (
            <Loader2 className={cn('size-3 animate-spin', step === 'projects' ? 'text-surface-panel/85' : 'text-accent-fg')} aria-hidden />
          ) : allProjectsUnderstood ? (
            <Check className={cn('size-3', step === 'projects' ? 'text-surface-panel' : 'text-success')} aria-hidden />
          ) : null}
        </button>
      </nav>
      <div
        style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
        className={cn('flex justify-end', APP_CHROME_NO_DRAG_CLASS)}
      >
        <OnboardingLanguageSwitch value={language} onChange={onLanguageChange} />
      </div>
    </header>
  );
}
