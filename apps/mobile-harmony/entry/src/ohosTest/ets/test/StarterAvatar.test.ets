import { describe, expect, it } from '@ohos/hypium';
import { Driver, ON, abilityDelegatorRegistry } from '@kit.TestKit';
import { ComponentContent, UIContext, window } from '@kit.ArkUI';

import { layoutState } from '../../../main/ets/service/layoutState';
import { XopcAssistantAvatar } from '../../../main/ets/view/AssistantAvatar';

@ComponentV2
struct StarterAvatarFixture {
  @Param reference: string = '';
  @Local waiting: boolean = false;

  build() {
    Column({ space: 16 }) {
      Stack() {
        XopcAssistantAvatar({ agentId: this.reference ? 'my-agent' : 'conductor', avatarReference: this.reference, appearance: 'configured', extent: 96,
          working: true, waiting: this.waiting })
      }.id('starter-avatar-sample').width(96).height(96)
      Button('Wait').id('starter-avatar-wait').onClick((): void => { this.waiting = true; })
    }.padding(24).backgroundColor(Color.White)
  }
}

@Builder
function starterAvatarFixture(reference: string) { StarterAvatarFixture({ reference: reference }) }

async function pixels(ui: UIContext): Promise<Uint8Array> {
  const image = await ui.getComponentSnapshot().get('starter-avatar-sample');
  try {
    const buffer = new ArrayBuffer(image.getPixelBytesNumber());
    image.readPixelsToBufferSync(buffer);
    return new Uint8Array(buffer);
  } finally { await image.release(); }
}

export default function starterAvatarTest(): void {
  describe('XopcStarterAvatar', (): void => {
    for (const reference of ['', 'xopc:runtime:codex', 'xopc:runtime:agy', 'xopc:runtime:claude']) {
      it('animates work and holds the waiting pose for ' + (reference || 'conductor'), 0, async (): Promise<void> => {
        const delegator = abilityDelegatorRegistry.getAbilityDelegator();
        const driver = Driver.create();
        await delegator.startAbility({ bundleName: 'ai.xopc.xopc', abilityName: 'EntryAbility' });
        await driver.delayMs(800);
        const ui = (await window.getLastWindow((await delegator.getCurrentTopAbility()).context)).getUIContext();
        const content = new ComponentContent(ui, wrapBuilder(starterAvatarFixture), reference);
        const reduced = layoutState.reduceMotion;
        try {
          layoutState.reduceMotion = false;
          await ui.getPromptAction().openCustomDialog(content, { autoCancel: false });
          await driver.waitForComponent(ON.id('starter-avatar-wait'), 5000);
          await driver.delayMs(500);
          const first = await pixels(ui);
          let changed = false;
          for (let i = 0; i < 5 && !changed; i++) {
            await driver.delayMs(220);
            const next = await pixels(ui);
            changed = first.some((value: number, index: number): boolean => value !== next[index]);
          }
          expect(changed).assertTrue();
          await (await driver.findComponent(ON.id('starter-avatar-wait'))).click();
          await driver.delayMs(200);
          const waiting = await pixels(ui);
          await driver.delayMs(390);
          const later = await pixels(ui);
          expect(waiting.every((value: number, index: number): boolean => value === later[index])).assertTrue();
        } finally {
          layoutState.reduceMotion = reduced;
          await ui.getPromptAction().closeCustomDialog(content);
          content.dispose();
        }
      }, 30000);
    }
  });
}
