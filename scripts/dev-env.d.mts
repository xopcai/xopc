export declare const DEFAULT_DEV_GATEWAY_PORT: number;
export declare const PRODUCTION_GATEWAY_PORT: number;
export declare const DEV_BROWSER_NATIVE_HOST_NAME: string;
export declare const CROSS_ENV_STRIP_KEYS: string[];
export declare const PROD_CREDENTIAL_STRIP_PATTERNS: RegExp[];

export interface DevPaths {
  stateDir: string;
  configPath: string;
  workspace: string;
  logDir: string;
  credentialsDir: string;
  piDir: string;
  electronUserDataDir: string;
  dbPath: string;
  devEnvFile: string;
}

export interface DevGatewayTarget {
  stateDir: string;
  configPath: string;
  dbPath: string;
  port: number;
  origin: string;
  token: string | null;
}

export interface DevGatewayIdentity {
  gatewayId: string;
  publicKeyPem: string;
}

export interface DevGatewayVerificationResult {
  ok: boolean;
  gatewayId?: string;
  reason?: string;
  actualGatewayId?: string;
  expectedGatewayId?: string;
  detail?: string;
}

export declare function resolveProductionStateDir(env?: NodeJS.ProcessEnv): string;
export declare function resolveDevStateDir(env?: NodeJS.ProcessEnv): string;
export declare function assertNotProductionPath(
  targetPath: string,
  label?: string,
  env?: NodeJS.ProcessEnv,
): void;
export declare function deriveDevPaths(stateDir: string, env?: NodeJS.ProcessEnv): DevPaths;
export declare function buildDevEnvironment(
  baseEnv?: NodeJS.ProcessEnv,
  options?: { stateDir?: string; devEnvFile?: string; extraEnv?: Record<string, string> },
): { env: NodeJS.ProcessEnv; paths: DevPaths };
export declare function resolveDevGatewayTarget(options?: {
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
  allowProductionPort?: boolean;
}): DevGatewayTarget;
export declare function readDevGatewayIdentityFromDb(stateDir: string): DevGatewayIdentity | null;
export declare function verifyLiveDevGatewayIdentity(params: {
  origin: string;
  token?: string | null;
  expectedGatewayId?: string;
  expectedPublicKeyPem?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<DevGatewayVerificationResult>;
export declare function isTcpPortFree(port: number, host?: string): Promise<boolean>;
