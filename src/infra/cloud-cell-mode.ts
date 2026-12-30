/**
 * Returns true when this process is running inside a hosted XOPC Cloud Cell
 * (`XOPC_CLOUD_CELL=true`). Kept in L0 `infra/` so lower layers can check the
 * runtime environment without depending upward on `src/gateway/`.
 */
export function isCloudCellMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.XOPC_CLOUD_CELL === 'true';
}
