import { vibrator } from '@kit.SensorServiceKit';

export type XopcHapticKind = 'light' | 'medium' | 'heavy' | 'selection' | 'success' | 'warning';

function presetEffectId(kind: XopcHapticKind): string {
  switch (kind) {
    case 'light':
    case 'selection':
      return 'haptic.effect.soft';
    case 'medium':
    case 'success':
      return 'haptic.effect.sharp';
    case 'heavy':
    case 'warning':
      return 'haptic.effect.hard';
  }
}

function fallbackDurationMs(kind: XopcHapticKind): number {
  switch (kind) {
    case 'selection':
      return 10;
    case 'light':
      return 14;
    case 'medium':
    case 'success':
      return 20;
    case 'heavy':
    case 'warning':
      return 28;
  }
}

function runTimedFallback(duration: number, usage: vibrator.VibrateAttribute): void {
  try {
    vibrator.startVibration({ type: 'time', duration }, usage).catch((): void => {
      // Ignore haptic failure on unsupported hardware or emulators.
    });
  } catch (_err) {
    // Ignore synchronous vibrator errors in unit tests or emulators.
  }
}

/** Triggers a platform-safe haptic feedback pulse with timed fallback for older/emulated devices. */
export function xopcHaptic(kind: XopcHapticKind): void {
  const usage: vibrator.VibrateAttribute = { id: 0, usage: 'touch' };
  const effectId = presetEffectId(kind);
  const duration = fallbackDurationMs(kind);
  try {
    if (vibrator.isSupportEffectSync(effectId)) {
      vibrator.startVibration({ type: 'preset', effectId, count: 1 }, usage).catch((): void => {
        runTimedFallback(duration, usage);
      });
      return;
    }
    runTimedFallback(duration, usage);
  } catch (_err) {
    runTimedFallback(duration, usage);
  }
}
