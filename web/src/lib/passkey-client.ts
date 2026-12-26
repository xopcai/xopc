export interface UserPasskeyRecord {
  id: string;
  name?: string | null;
  deviceType?: string | null;
  backedUp?: boolean;
  createdAt?: string | number | null;
  transports?: string | null;
}

function base64UrlToUint8Array(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== 'undefined'
    && typeof window.PublicKeyCredential !== 'undefined'
    && Boolean(navigator.credentials?.create)
    && Boolean(navigator.credentials?.get)
  );
}

export function defaultPasskeyDeviceName(): string {
  if (typeof navigator === 'undefined') return 'XOPC Passkey';
  const ua = navigator.userAgent;
  if (/iPhone|iPad/i.test(ua)) return 'iPhone / iPad';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac Touch ID';
  if (/Windows/i.test(ua)) return 'Windows Hello';
  if (/Android/i.test(ua)) return 'Android Passkey';
  return 'Browser Passkey';
}

export async function listUserPasskeys(signal?: AbortSignal): Promise<UserPasskeyRecord[]> {
  const res = await fetch('/api/auth/passkey/list-user-passkeys', {
    method: 'GET',
    credentials: 'same-origin',
    signal: signal ?? AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = (await res.json().catch(() => [])) as unknown;
  if (Array.isArray(data)) return data as UserPasskeyRecord[];
  if (data && typeof data === 'object' && Array.isArray((data as { passkeys?: unknown }).passkeys)) {
    return (data as { passkeys: UserPasskeyRecord[] }).passkeys;
  }
  return [];
}

interface BetterAuthRegisterOptions {
  challenge: string;
  rp: { name: string; id?: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: PublicKeyCredentialParameters[];
  timeout?: number;
  excludeCredentials?: Array<{
    id: string;
    type: PublicKeyCredentialType;
    transports?: AuthenticatorTransport[];
  }>;
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  attestation?: AttestationConveyancePreference;
  extensions?: AuthenticationExtensionsClientInputs;
}

export async function registerUserPasskey(
  name?: string,
  options?: { zh?: boolean },
): Promise<UserPasskeyRecord | null> {
  const zh = options?.zh === true;
  if (!isWebAuthnSupported()) {
    throw new Error(zh ? '当前浏览器不支持 Passkey（WebAuthn）' : 'Passkey (WebAuthn) is not supported in this browser');
  }

  const trimmedName = (name?.trim() || defaultPasskeyDeviceName()).slice(0, 64);
  const query = new URLSearchParams({ name: trimmedName });
  const optRes = await fetch(`/api/auth/passkey/generate-register-options?${query.toString()}`, {
    method: 'GET',
    credentials: 'same-origin',
  });
  if (!optRes.ok) {
    const body = (await optRes.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message || (zh ? '无法获取 Passkey 注册质询' : 'Failed to load passkey registration options'));
  }

  const serverOpts = (await optRes.json()) as BetterAuthRegisterOptions;
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.create({
      publicKey: {
        challenge: base64UrlToUint8Array(serverOpts.challenge) as BufferSource,
        rp: serverOpts.rp,
        user: {
          ...serverOpts.user,
          id: base64UrlToUint8Array(serverOpts.user.id) as BufferSource,
        },
        pubKeyCredParams: serverOpts.pubKeyCredParams,
        timeout: serverOpts.timeout ?? 60_000,
        excludeCredentials: serverOpts.excludeCredentials?.map((c) => ({
          ...c,
          id: base64UrlToUint8Array(c.id) as BufferSource,
        })),
        authenticatorSelection: serverOpts.authenticatorSelection,
        attestation: serverOpts.attestation ?? 'none',
        ...(serverOpts.extensions ? { extensions: serverOpts.extensions } : {}),
      },
    })) as PublicKeyCredential | null;
  } catch (err) {
    const domErr = err as { name?: string; message?: string };
    if (domErr?.name === 'InvalidStateError') {
      throw new Error(zh ? '该设备已绑定过 Passkey' : 'This authenticator is already registered');
    }
    if (domErr?.name === 'NotAllowedError') {
      throw new Error(zh ? '已取消 Passkey 注册' : 'Passkey registration was cancelled');
    }
    throw new Error(domErr?.message || (zh ? 'Passkey 创建失败' : 'Failed to create passkey'));
  }

  if (!credential) {
    throw new Error(zh ? '已取消 Passkey 注册' : 'Passkey registration was cancelled');
  }

  const attestation = credential.response as AuthenticatorAttestationResponse & {
    getTransports?: () => AuthenticatorTransport[];
    getPublicKey?: () => ArrayBuffer | null;
    getPublicKeyAlgorithm?: () => number;
    getAuthenticatorData?: () => ArrayBuffer;
  };
  const publicKeyBuf = typeof attestation.getPublicKey === 'function' ? attestation.getPublicKey() : null;
  const authDataBuf = typeof attestation.getAuthenticatorData === 'function' ? attestation.getAuthenticatorData() : null;

  const verifyRes = await fetch('/api/auth/passkey/verify-registration', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: trimmedName,
      response: {
        id: credential.id,
        rawId: bufferToBase64Url(credential.rawId),
        type: credential.type,
        ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
        response: {
          attestationObject: bufferToBase64Url(attestation.attestationObject),
          clientDataJSON: bufferToBase64Url(attestation.clientDataJSON),
          ...(typeof attestation.getTransports === 'function' ? { transports: attestation.getTransports() } : {}),
          ...(typeof attestation.getPublicKeyAlgorithm === 'function'
            ? { publicKeyAlgorithm: attestation.getPublicKeyAlgorithm() }
            : {}),
          ...(publicKeyBuf ? { publicKey: bufferToBase64Url(publicKeyBuf) } : {}),
          ...(authDataBuf ? { authenticatorData: bufferToBase64Url(authDataBuf) } : {}),
        },
      },
    }),
  });

  if (!verifyRes.ok) {
    const body = (await verifyRes.json().catch(() => null)) as { code?: string; message?: string } | null;
    if (body?.code === 'SESSION_IS_NOT_FRESH' || /not fresh/i.test(body?.message ?? '')) {
      throw new Error(
        zh
          ? '当前登录会话已超过安全验证时效，请退出重新登录后再绑定 Passkey。'
          : 'Your session is no longer fresh. Please sign out and sign in again to add a Passkey.',
      );
    }
    throw new Error(body?.message || (zh ? 'Passkey 验证保存失败' : 'Failed to verify and save passkey'));
  }

  return (await verifyRes.json().catch(() => null)) as UserPasskeyRecord | null;
}

export async function deleteUserPasskey(id: string): Promise<void> {
  const res = await fetch('/api/auth/passkey/delete-passkey', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message || `HTTP ${res.status}`);
  }
}
