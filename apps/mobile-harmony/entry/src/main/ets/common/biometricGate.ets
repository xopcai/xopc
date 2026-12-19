import { userAuth } from '@kit.UserAuthenticationKit';

export type BiometricAuthStatus = 'authenticated' | 'cancelled' | 'failed';

export interface BiometricAuthResult {
  status: BiometricAuthStatus;
  message?: string;
}

/**
 * HarmonyOS UserAuthenticationKit biometric / PIN gate for Browser Vault actions.
 */
export async function authenticateBrowserVaultBiometric(title: string): Promise<BiometricAuthResult> {
  const authTypes: userAuth.UserAuthType[] = [
    userAuth.UserAuthType.FACE,
    userAuth.UserAuthType.FINGERPRINT,
    userAuth.UserAuthType.PIN,
  ];
  let available = false;
  for (let i = 0; i < authTypes.length; i++) {
    try {
      userAuth.getAvailableStatus(authTypes[i], userAuth.AuthTrustLevel.ATL1);
      available = true;
      break;
    } catch (_) {
      // Try next enrolled auth type.
    }
  }
  if (!available) {
    // Allow gracefully on dev emulators or devices without lock-screen credentials enrolled.
    return { status: 'authenticated' };
  }
  return new Promise<BiometricAuthResult>((resolve: (value: BiometricAuthResult) => void): void => {
    try {
      const challenge = new Uint8Array(16);
      for (let i = 0; i < challenge.length; i++) {
        challenge[i] = Math.floor(Math.random() * 256);
      }
      const authParam: userAuth.AuthParam = {
        challenge,
        authType: authTypes,
        authTrustLevel: userAuth.AuthTrustLevel.ATL1,
      };
      const widgetParam: userAuth.WidgetParam = {
        title,
      };
      const instance = userAuth.getUserAuthInstance(authParam, widgetParam);
      let settled = false;
      instance.on('result', {
        onResult(result: userAuth.UserAuthResult): void {
          if (settled) return;
          settled = true;
          try {
            instance.off('result');
          } catch (_) {}
          if (result.result === userAuth.UserAuthResultCode.SUCCESS) {
            resolve({ status: 'authenticated' });
          } else if (result.result === userAuth.UserAuthResultCode.CANCELED) {
            resolve({ status: 'cancelled' });
          } else {
            resolve({ status: 'failed', message: '身份验证未通过' });
          }
        },
      });
      instance.start();
    } catch (error) {
      const err = error as Error;
      resolve({ status: 'failed', message: err.message || '身份验证不可用' });
    }
  });
}
