// GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens.
export const XOPC_GENERATED_RADIUS_XS = 8;
export const XOPC_GENERATED_RADIUS_SM = 12;
export const XOPC_GENERATED_RADIUS_MD = 16;
export const XOPC_GENERATED_RADIUS_LG = 20;
export const XOPC_GENERATED_RADIUS_COMPOSER = 24;
export const XOPC_GENERATED_RADIUS_PILL = 999;

export function xopcGeneratedCornerScale(scheme: string): number {
  if (scheme === 'emerald') {
    return 0.8;
  }
  if (scheme === 'clay') {
    return 1.2;
  }
  return 1.0;
}

export function xopcGeneratedSurfaceHex(scheme: string, dark: boolean): string {
  if (scheme === 'porcelain') {
    return dark ? '#211C19' : '#F5EFE6';
  }
  if (scheme === 'emerald') {
    return dark ? '#070D0A' : '#EBF6EF';
  }
  if (scheme === 'clay') {
    return dark ? '#0C1A1A' : '#F5EDE1';
  }
  return dark ? '#14171C' : '#F2F4F7';
}
