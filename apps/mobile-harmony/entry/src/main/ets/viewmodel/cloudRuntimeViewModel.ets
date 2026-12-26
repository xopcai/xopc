import { cloudRuntimeStatus, XopcCloudRuntimeStatus } from '../service/cloudAuth';

@ObservedV2
export class XopcCloudRuntimeViewModel {
  @Trace isWaking: boolean = false;
  @Trace wakeStartedAtMs: number = 0;
  @Trace insufficientCredits: boolean = false;
  @Trace creditsBalance: number = -1;
  @Trace email: string = '';
  @Trace cellState: string = '';

  constructor() {
    cloudRuntimeStatus.subscribe((status: XopcCloudRuntimeStatus): void => {
      this.isWaking = status.isWaking;
      this.wakeStartedAtMs = status.wakeStartedAtMs;
      this.insufficientCredits = status.insufficientCredits;
      this.creditsBalance = status.creditsBalance;
      this.email = status.email;
      this.cellState = status.cellState;
    });
  }
}

export const cloudRuntimeModel: XopcCloudRuntimeViewModel = new XopcCloudRuntimeViewModel();
