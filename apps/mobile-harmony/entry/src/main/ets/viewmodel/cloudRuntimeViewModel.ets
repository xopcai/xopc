import { cloudRuntimeStatus, XopcCloudRuntimeStatus } from '../service/cloudAuth';

@ObservedV2
export class XopcCloudRuntimeViewModel {
  @Trace isWaking: boolean = false;
  @Trace wakeStartedAtMs: number = 0;
  @Trace insufficientCredits: boolean = false;
  @Trace inviteRequired: boolean = false;
  @Trace accessRevoked: boolean = false;
  @Trace waitlistStatus: string = 'none';
  @Trace accessReason: string = '';
  @Trace creditsBalance: number = -1;
  @Trace grantedCredits: number = -1;
  @Trace purchasedCredits: number = -1;
  @Trace email: string = '';
  @Trace displayName: string = '';
  @Trace cellState: string = '';
  @Trace cellReady: boolean = false;

  constructor() {
    cloudRuntimeStatus.subscribe((status: XopcCloudRuntimeStatus): void => {
      this.isWaking = status.isWaking;
      this.wakeStartedAtMs = status.wakeStartedAtMs;
      this.insufficientCredits = status.insufficientCredits;
      this.inviteRequired = status.inviteRequired;
      this.accessRevoked = status.accessRevoked;
      this.waitlistStatus = status.waitlistStatus;
      this.accessReason = status.accessReason;
      this.creditsBalance = status.creditsBalance;
      this.grantedCredits = status.grantedCredits;
      this.purchasedCredits = status.purchasedCredits;
      this.email = status.email;
      this.displayName = status.displayName;
      this.cellState = status.cellState;
      this.cellReady = status.cellReady;
    });
  }
}

export const cloudRuntimeModel: XopcCloudRuntimeViewModel = new XopcCloudRuntimeViewModel();
