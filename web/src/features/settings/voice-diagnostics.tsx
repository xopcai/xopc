import { Loader2, Mic, Square } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';

import { VoiceCallContext } from '@/features/voice/realtime/voice-call-context';
import { ensureElectronMicrophonePermission, requestPreferredMicrophoneStream } from '@/features/voice/microphone-access';
import { acquireMicrophoneLease, releaseMicrophoneLease } from '@/features/voice/microphone-lease';
import { Button } from '@/components/ui/button';
import { PcmFrameCapture, PcmStreamEncoder } from '@xopcai/composer-core/pcm-wav-recorder';
import { VoiceSessionClient } from '@/features/voice/realtime/voice-session-client';
import type { VoiceSettingsMessages } from '@/i18n/messages';

type Phase = 'idle' | 'connecting' | 'listening' | 'passed' | 'error';

/** Exercises real microphone input without creating a chat or invoking an agent. */
export function VoiceDiagnostics({ v, canListen, disabled, onVerified }: {
  v: VoiceSettingsMessages;
  canListen: boolean;
  disabled: boolean;
  onVerified?: (result: { input: boolean }) => void;
}) {
  const s = v.setup;
  const callActive = useContext(VoiceCallContext)?.active ?? false;
  const [phase, setPhase] = useState<Phase>('idle');
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState('');
  const phaseRef = useRef<Phase>('idle');
  const disposeRef = useRef<(() => void) | null>(null);
  const leaseOwnerRef = useRef(Symbol('voice-diagnostics'));

  const transition = (next: Phase) => { phaseRef.current = next; setPhase(next); };
  const stop = () => {
    disposeRef.current?.();
    disposeRef.current = null;
  };
  useEffect(() => () => disposeRef.current?.(), []);

  async function run() {
    stop();
    onVerified?.({ input: false });
    setTranscript('');
    setError('');
    transition('connecting');
    const controller = new AbortController();
    let stream: MediaStream | undefined;
    let capture: PcmFrameCapture | undefined;
    let client: VoiceSessionClient | undefined;
    const stopInput = () => {
      releaseMicrophoneLease(leaseOwnerRef.current);
      capture?.cancel();
      stream?.getTracks().forEach((track) => track.stop());
      client?.stop('surface_closed');
    };
    if (!acquireMicrophoneLease(leaseOwnerRef.current)) {
      fail(s.testFailed);
      return;
    }
    const timeout = window.setTimeout(() => fail(s.timeout), 60_000);
    disposeRef.current = () => {
      controller.abort();
      window.clearTimeout(timeout);
      stopInput();
    };
    function fail(message: string) {
      if (controller.signal.aborted) return;
      transition('error');
      setError(message);
      stop();
    }
    try {
      try {
        await ensureElectronMicrophonePermission();
      } catch {
        throw new Error(s.microphoneDenied);
      }
      controller.signal.throwIfAborted();
      stream = await requestPreferredMicrophoneStream(controller.signal);
      if (controller.signal.aborted) { stopInput(); return; }
      client = await VoiceSessionClient.connect({
        purpose: 'dictation',
        signal: controller.signal,
        onEvent: (event) => {
          if (controller.signal.aborted) return;
          if (event.type === 'session.error') fail(s.testFailed);
          if (phaseRef.current !== 'listening') return;
          if (event.type === 'input.transcript.delta') setTranscript(event.payload.text);
          if (event.type === 'input.transcript.final' && event.payload.text.trim()) {
            setTranscript(event.payload.text.trim());
            transition('passed');
            onVerified?.({ input: true });
            stop();
          }
        },
        onClose: () => {
          if (phaseRef.current === 'listening' || phaseRef.current === 'connecting') fail(s.testFailed);
        },
      });
      if (controller.signal.aborted) { stopInput(); return; }
      let encoder: PcmStreamEncoder | undefined;
      capture = await PcmFrameCapture.start(stream, {
        onSamples: (samples) => {
          if (encoder && !controller.signal.aborted) client?.sendAudio(encoder.push(samples));
        },
      });
      if (controller.signal.aborted) { stopInput(); return; }
      encoder = new PcmStreamEncoder(capture.sampleRate, client.session.inputFormat.sampleRate);
      transition('listening');
    } catch (err) {
      if (controller.signal.aborted) { stopInput(); return; }
      fail(err instanceof Error ? err.message : s.testFailed);
    }
  }

  const busy = phase === 'connecting' || phase === 'listening';
  return (
    <div className="space-y-3 rounded-xl bg-surface-base/45 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="primary" disabled={callActive || disabled || !canListen || busy} onClick={() => void run()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Mic className="size-4" />}
          {s.testInput}
        </Button>
        {busy ? <Button type="button" variant="ghost" onClick={() => { stop(); transition('idle'); }}><Square className="size-4" />{v.tts.test.stop}</Button> : null}
      </div>
      <div role="status" aria-live="polite" className="space-y-2 text-xs text-fg-muted">
        {phase === 'idle' ? <p>{callActive ? v.experience.endCallBeforeTest : disabled ? s.saveBeforeTest : s.microphoneHint}</p> : null}
        {phase === 'connecting' ? <p>{s.connecting}</p> : null}
        {phase === 'listening' ? <p>{s.speakNow}</p> : null}
        {transcript ? <p className="rounded-lg bg-surface-base p-3 text-sm text-fg">{transcript}</p> : null}
        {phase === 'passed' ? <p>{s.inputPassed}</p> : null}
        {phase === 'error' ? <p role="alert" className="text-red-600 dark:text-red-400">{error}</p> : null}
      </div>
    </div>
  );
}
