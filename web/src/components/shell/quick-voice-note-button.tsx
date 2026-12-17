import { AudioLines } from 'lucide-react';
import { memo } from 'react';
import { useNavigate } from 'react-router-dom';

import { APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { Button } from '@/components/ui/button';
import { useNoteRecorderStore } from '@/features/notes/recordings/note-recorder-store';
import { createNoteAndStartRecording } from '@/features/notes/recordings/start-voice-note';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

export const QuickVoiceNoteButton = memo(function QuickVoiceNoteButton({
  className,
}: {
  className?: string;
}) {
  const navigate = useNavigate();
  const language = useLocaleStore((s) => s.language);
  const token = useGatewayStore((s) => s.conversationId);
  const phase = useNoteRecorderStore((s) => s.phase);
  const label = messages(language).notes.home.voiceNote;
  const recording = phase === 'recording' || phase === 'starting';
  const active = phase !== 'idle';

  return (
    <Button
      type="button"
      variant="ghost"
      disabled={!token}
      aria-pressed={active || undefined}
      className={cn(
        'relative size-8 shrink-0 rounded-xl p-0',
        recording && 'text-danger hover:text-danger',
        !recording && active && 'text-accent-fg hover:text-accent-fg',
        APP_CHROME_NO_DRAG_CLASS,
        className,
      )}
      title={label}
      aria-label={label}
      onClick={() => {
        if (!token) return;
        void createNoteAndStartRecording(navigate, { floating: true }).catch((err) => {
          console.error('[QuickVoiceNote] Failed to start voice note:', err);
        });
      }}
    >
      <AudioLines className="size-4" strokeWidth={1.6} aria-hidden />
      {recording ? (
        <span
          aria-hidden
          className="pointer-events-none absolute right-1.5 top-1.5 size-1.5 rounded-full bg-danger"
        />
      ) : null}
    </Button>
  );
});
