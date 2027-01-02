import { isCloudDownloadUrl } from '../common/protocol';
import { gatewaySession } from '../service/gatewaySession';
import { realtimeClient } from '../service/realtimeClient';
import { XopcGatewayProbe, XopcProfile } from '../model/gateway';
import { pushNotifications } from '../service/pushNotifications';

export type XopcGatewayPage = 'hidden' | 'manage' | 'add';
export type XopcGatewayAddMode = 'welcome' | 'cloud' | 'self-hosted' | 'scan' | 'paste-link';

export interface XopcGatewayProbeState {
  gatewayId: string; phase: string; result?: XopcGatewayProbe; error: string;
}

@ObservedV2
export class XopcConnectionViewModel {
  @Trace busy: boolean = false;
  @Trace connected: boolean = false;
  @Trace gatewayName: string = '';
  @Trace confirmationCode: string = '';
  @Trace errorMessage: string = '';
  @Trace gatewayPage: XopcGatewayPage = 'hidden';
  @Trace gatewayAddMode: XopcGatewayAddMode = 'self-hosted';
  @Trace accountSettingsTrigger: number = 0;
  @Trace profiles: XopcProfile[] = [];
  @Trace activeGatewayId: string = '';
  @Trace activeIsCloud: boolean = false;
  @Trace activeRouteId: string = '';
  @Trace switchingGatewayId: string = '';
  @Trace probes: XopcGatewayProbeState[] = [];
  @Trace pendingExternalLinkVersion: number = 0;
  private pendingExternalLink: string = '';
  private probeGeneration: number = 0;

  probeState(gatewayId: string): XopcGatewayProbeState | undefined {
    return this.probes.find((item: XopcGatewayProbeState): boolean => item.gatewayId === gatewayId);
  }

  private setProbe(state: XopcGatewayProbeState): void {
    this.probes = this.probes.filter((item: XopcGatewayProbeState): boolean => item.gatewayId !== state.gatewayId).concat([state]);
  }

  private isCloudAuthFailure(error: Object): boolean {
    const status = (error as Record<string, Object>)['status'];
    if (status === 401 || status === 403) return true;
    const message = (error as Error).message;
    return message === 'DEVICE_AUTH_DENIED'
      || message === 'DEVICE_CREDENTIALS_MISSING'
      || message === 'NOT_PAIRED'
      || message === 'HTTP_401'
      || message === 'HTTP_403';
  }

  async probeOne(gatewayId: string): Promise<void> {
    if (!this.profiles.some((item: XopcProfile): boolean => item.gatewayId === gatewayId)
      || this.probeState(gatewayId)?.phase === 'checking') return;
    const generation = this.probeGeneration;
    this.setProbe({ gatewayId, phase: 'checking', error: '' });
    try {
      const result = await gatewaySession.probeProfile(gatewayId);
      if (generation === this.probeGeneration) {
        const phase = result.status === 'ok' || result.status === 'healthy' ? 'online' : 'degraded';
        this.setProbe({ gatewayId, phase, result, error: '' });
      }
    } catch (error) {
      const code = this.isCloudAuthFailure(error as Object) ? 'DEVICE_AUTH_DENIED' : (error as Error).message;
      if (generation === this.probeGeneration) this.setProbe({ gatewayId, phase: 'offline', error: code });
    }
  }

  async probeAll(): Promise<void> {
    await Promise.all(this.profiles.map((profile: XopcProfile): Promise<void> => this.probeOne(profile.gatewayId)));
  }

  private syncProfiles(): void {
    const profile = gatewaySession.currentProfile();
    this.profiles = gatewaySession.savedProfiles().sort((left: XopcProfile, right: XopcProfile): number =>
      left.gatewayId === profile?.gatewayId ? -1 : right.gatewayId === profile?.gatewayId ? 1 : 0);
    this.activeGatewayId = profile?.gatewayId ?? '';
    this.activeIsCloud = !!profile && profile.kind === 'cloud';
    this.activeRouteId = profile?.activeRouteId ?? '';
    this.gatewayName = profile?.name ?? ''; this.connected = !!profile;
  }

  openGateways(): void {
    if (this.busy || pushNotifications.busy) return;
    this.syncProfiles(); this.errorMessage = ''; this.gatewayPage = 'manage';
    this.probeGeneration++; this.probes = [];
    void this.probeAll();
  }
  closeGateways(): void {
    if (this.busy) return;
    this.gatewayPage = 'hidden'; this.errorMessage = '';
    this.probeGeneration++;
    this.syncProfiles();
  }
  addGateway(mode: XopcGatewayAddMode = 'self-hosted'): void {
    if (this.busy) return;
    this.gatewayAddMode = mode;
    this.gatewayPage = 'add';
    this.errorMessage = '';
  }

  openCloudSignIn(): void {
    this.addGateway('cloud');
  }

  requestOpenCloudAccount(): void {
    this.gatewayPage = 'hidden';
    this.accountSettingsTrigger++;
  }

  openExternalPairingLink(link: string): void {
    const trimmed = link.trim();
    if (!trimmed) return;
    // Never auto-pair on an external deep link; prefill paste-link mode so the user confirms explicitly.
    this.pendingExternalLink = trimmed;
    this.pendingExternalLinkVersion += 1;
    this.gatewayAddMode = 'paste-link';
    this.gatewayPage = 'add';
    this.errorMessage = '';
  }

  consumePendingExternalLink(): string {
    const link = this.pendingExternalLink;
    this.pendingExternalLink = '';
    return link;
  }

  async activate(gatewayId: string): Promise<void> {
    if (this.busy || pushNotifications.busy) return;
    this.busy = true; this.switchingGatewayId = gatewayId; this.errorMessage = '';
    try {
      await gatewaySession.activate(gatewayId);
      this.probeGeneration++;
      realtimeClient.reset(); pushNotifications.reset();
      this.syncProfiles(); this.gatewayPage = 'hidden';
      if (!this.activeIsCloud || !gatewaySession.isCloudInviteRequired()) realtimeClient.start();
    } catch (error) {
      const target = this.profiles.find((item: XopcProfile): boolean => item.gatewayId === gatewayId);
      const authExpired = target?.kind === 'cloud' && this.isCloudAuthFailure(error as Object);
      const probeCode = authExpired ? 'DEVICE_AUTH_DENIED' : ((error as Error).message || 'SWITCH_FAILED');
      this.errorMessage = authExpired ? 'CLOUD_AUTH_EXPIRED' : probeCode;
      this.setProbe({ gatewayId, phase: 'offline', error: probeCode });
    }
    finally { this.switchingGatewayId = ''; this.busy = false; }
  }

  async selectRoute(gatewayId: string, routeId: string): Promise<void> {
    if (this.busy || pushNotifications.busy || this.activeGatewayId !== gatewayId) return;
    this.busy = true; this.errorMessage = '';
    try {
      const result = await gatewaySession.selectRoute(gatewayId, routeId);
      this.probeGeneration++;
      this.syncProfiles();
      const phase = result.status === 'ok' || result.status === 'healthy' ? 'online' : 'degraded';
      this.setProbe({ gatewayId, phase, result, error: '' });
      realtimeClient.reset();
      realtimeClient.start();
    } catch (_) { this.errorMessage = 'ROUTE_SWITCH_FAILED'; }
    finally { this.busy = false; }
  }

  async rename(gatewayId: string, name: string): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.errorMessage = '';
    try { await gatewaySession.renameProfile(gatewayId, name); this.syncProfiles(); }
    catch (error) { this.errorMessage = (error as Error).message; }
    finally { this.busy = false; }
  }

  async remove(gatewayId: string): Promise<void> {
    if (this.busy || pushNotifications.busy) return;
    this.busy = true; this.errorMessage = '';
    try {
      const wasActive = gatewayId === this.activeGatewayId;
      if (wasActive) {
        if (pushNotifications.enabled && !await pushNotifications.disable()) throw new Error('PUSH_REMOVE_FAILED');
      }
      await gatewaySession.removeProfile(gatewayId); this.syncProfiles();
      if (wasActive) { realtimeClient.reset(); pushNotifications.reset(); if (this.connected) realtimeClient.start(); }
      this.probes = this.probes.filter((item: XopcGatewayProbeState): boolean => item.gatewayId !== gatewayId);
    } catch (error) { this.errorMessage = (error as Error).message; }
    finally { this.busy = false; }
  }

  async restore(): Promise<void> {
    this.busy = true;
    try {
      const profile = await gatewaySession.restore((code: string): void => { this.confirmationCode = code; });
      if (profile) { this.gatewayName = profile.name; this.connected = true; realtimeClient.start(); }
    } catch (error) { this.errorMessage = (error as Error).message; }
    finally {
      this.syncProfiles(); this.busy = false; this.confirmationCode = '';
      if (this.connected && this.gatewayPage === 'hidden') realtimeClient.start();
    }
  }

  async connect(link: string): Promise<void> {
    if (this.busy) {
      this.errorMessage = 'GATEWAY_OPERATION_BUSY';
      return;
    }
    if (isCloudDownloadUrl(link)) {
      this.errorMessage = 'CLOUD_DOWNLOAD_QR';
      return;
    }
    this.busy = true; this.errorMessage = ''; this.confirmationCode = '';
    try {
      realtimeClient.reset(); pushNotifications.reset();
      const profile = await gatewaySession.pair(link, (code: string): void => { this.confirmationCode = code; });
      this.gatewayName = profile.name; this.connected = true;
      if (this.gatewayPage === 'add') this.gatewayPage = 'hidden';
      this.syncProfiles();
      if (!this.activeIsCloud || !gatewaySession.isCloudInviteRequired()) realtimeClient.start();
    } catch (error) {
      this.errorMessage = (error as Error).message;
      const profile = gatewaySession.currentProfile();
      if (profile) { this.gatewayName = profile.name; this.connected = true; }
    }
    finally { this.syncProfiles(); this.busy = false; this.confirmationCode = ''; }
  }

  async cancel(): Promise<void> {
    try { await gatewaySession.cancelPairing(); this.errorMessage = ''; }
    catch (error) { this.errorMessage = (error as Error).message; }
    finally {
      this.busy = false; this.confirmationCode = ''; this.syncProfiles();
      if (!this.errorMessage && (this.gatewayPage === 'add' || this.profiles.length > 0)) this.gatewayPage = 'manage';
    }
  }

  async fetchCloudAuthProviders(): Promise<string[]> {
    const discovered = await gatewaySession.cloudAuth.fetchAuthProviders();
    if (!discovered || discovered.providers.length === 0) return ['google', 'github'];
    const supported = discovered.providers.filter((p: string): boolean => p === 'google' || p === 'github');
    return supported.length > 0 ? supported : ['google', 'github'];
  }

  async startCloudSocialSignIn(provider: string): Promise<string> {
    if (this.busy) throw new Error('BUSY');
    this.busy = true; this.errorMessage = '';
    try {
      return await gatewaySession.startCloudSocialSignIn(provider);
    } catch (error) {
      this.errorMessage = (error as Error).message;
      throw error as Error;
    } finally {
      this.busy = false;
    }
  }

  async completeCloudSocialSignIn(provider: string, callbackUri: string): Promise<void> {
    if (this.busy) throw new Error('BUSY');
    this.busy = true; this.errorMessage = '';
    try {
      const tokens = await gatewaySession.completeCloudSocialSignIn(provider, callbackUri, 'HarmonyOS');
      realtimeClient.reset(); pushNotifications.reset();
      const profile = await gatewaySession.activateCloudSession(tokens, tokens.email ?? '');
      this.gatewayName = profile.name; this.connected = true;
      if (this.gatewayPage === 'add') this.gatewayPage = 'hidden';
      this.syncProfiles();
      if (!this.activeIsCloud || !gatewaySession.isCloudInviteRequired()) realtimeClient.start();
    } catch (error) {
      this.errorMessage = (error as Error).message;
      throw error as Error;
    } finally {
      this.syncProfiles(); this.busy = false;
    }
  }

  async sendCloudOtp(email: string): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.errorMessage = '';
    try {
      await gatewaySession.cloudAuth.sendEmailOtp(email);
    } catch (error) {
      this.errorMessage = (error as Error).message;
      throw error as Error;
    } finally {
      this.busy = false;
    }
  }

  async signInCloudWithOtp(email: string, otp: string): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.errorMessage = '';
    try {
      const tokens = await gatewaySession.cloudAuth.signInWithEmailOtp(email, otp, 'HarmonyOS');
      realtimeClient.reset(); pushNotifications.reset();
      const profile = await gatewaySession.activateCloudSession(tokens, email);
      this.gatewayName = profile.name; this.connected = true;
      if (this.gatewayPage === 'add') this.gatewayPage = 'hidden';
      this.syncProfiles();
      if (!this.activeIsCloud || !gatewaySession.isCloudInviteRequired()) realtimeClient.start();
    } catch (error) {
      this.errorMessage = (error as Error).message;
      throw error as Error;
    } finally {
      this.syncProfiles(); this.busy = false;
    }
  }

  async refreshCloudBootstrap(): Promise<void> {
    try { await gatewaySession.refreshCloudBootstrap(); }
    catch (_) { /* non-fatal */ }
  }

  async redeemCloudInvite(code: string): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.errorMessage = '';
    try {
      await gatewaySession.redeemCloudInvite(code);
      realtimeClient.reset();
      realtimeClient.start();
    } catch (error) {
      this.errorMessage = (error as Error).message;
      throw error as Error;
    } finally {
      this.busy = false;
    }
  }

  async joinCloudWaitlist(): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.errorMessage = '';
    try {
      await gatewaySession.joinCloudWaitlist();
    } catch (error) {
      this.errorMessage = (error as Error).message;
      throw error as Error;
    } finally {
      this.busy = false;
    }
  }

  async deleteCloudAccount(gatewayId: string): Promise<void> {
    if (this.busy || pushNotifications.busy) return;
    this.busy = true; this.errorMessage = '';
    try {
      const wasActive = gatewayId === this.activeGatewayId;
      await gatewaySession.deleteCloudAccount(gatewayId);
      this.syncProfiles();
      if (wasActive) {
        realtimeClient.reset(); pushNotifications.reset();
        if (this.connected) realtimeClient.start();
      }
      this.probes = this.probes.filter((item: XopcGatewayProbeState): boolean => item.gatewayId !== gatewayId);
    } catch (error) {
      this.errorMessage = (error as Error).message;
      throw error as Error;
    } finally {
      this.busy = false;
    }
  }
}

export const connectionModel: XopcConnectionViewModel = new XopcConnectionViewModel();
