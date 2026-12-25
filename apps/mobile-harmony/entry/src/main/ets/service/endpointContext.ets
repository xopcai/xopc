import { i18n } from '@kit.LocalizationKit';
import { XopcEnvironment, XopcPingPayload } from '../model/realtime';

export class XopcEndpointEnvironment {
  private current?: XopcEnvironment;
  private acknowledged: number = 0;

  ping(foreground: boolean): XopcPingPayload {
    const ping: XopcPingPayload = { availability: foreground ? 'foreground' : 'background' };
    if (!foreground) return ping;
    try {
      const timezone = i18n.getTimeZone().getID();
      const locale = i18n.System.getSystemLocale();
      if (!this.current || this.current.timezone !== timezone || this.current.locale !== locale) {
        this.current = { sequence: (this.current?.sequence ?? 0) + 1, timezone: timezone, locale: locale };
      }
      if (this.acknowledged !== this.current.sequence) ping.environment = this.current;
    } catch {
      // Local settings must not block connection probes.
    }
    return ping;
  }

  acknowledge(sequence?: number): void {
    if (sequence !== undefined && sequence === this.current?.sequence) this.acknowledged = sequence;
  }
}
