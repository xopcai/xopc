import {
  XOPC_GENERATED_RADIUS_COMPOSER,
  XOPC_GENERATED_RADIUS_LG,
  XOPC_GENERATED_RADIUS_MD,
  XOPC_GENERATED_RADIUS_PILL,
  XOPC_GENERATED_RADIUS_SM,
  XOPC_GENERATED_RADIUS_XS,
} from './generatedTokens';

/** Shared spatial, radius, typography, and iconography tokens for HarmonyOS views. */
export const XOPC_PAGE_PADDING_X: number = 16;
export const XOPC_SHEET_PADDING_X: number = 20;
export const XOPC_CARD_PADDING: number = 16;
export const XOPC_CARD_PADDING_COMPACT: number = 14;
export const XOPC_ITEM_GAP: number = 8;
export const XOPC_GROUP_GAP: number = 12;
export const XOPC_SECTION_GAP: number = 24;

export const XOPC_RADIUS_XS: number = XOPC_GENERATED_RADIUS_XS;
export const XOPC_RADIUS_SM: number = XOPC_GENERATED_RADIUS_SM;
export const XOPC_RADIUS_MD: number = XOPC_GENERATED_RADIUS_MD;
export const XOPC_RADIUS_LG: number = XOPC_GENERATED_RADIUS_LG;
export const XOPC_RADIUS_COMPOSER: number = XOPC_GENERATED_RADIUS_COMPOSER;
export const XOPC_RADIUS_PILL: number = XOPC_GENERATED_RADIUS_PILL;

export const XOPC_BUTTON_HEIGHT_SM: number = 36;
export const XOPC_BUTTON_HEIGHT_MD: number = 44;
export const XOPC_BUTTON_HEIGHT_LG: number = 48;

export const XOPC_ICON_HEADER: number = 20;
export const XOPC_ICON_ROW: number = 18;
export const XOPC_ICON_CHEVRON: number = 14;
export const XOPC_DISABLED_OPACITY: number = 0.42;

export function xopcBackIcon(): Resource {
  return $r('sys.symbol.arrow_left');
}

export function xopcMoreIcon(): Resource {
  return $r('sys.symbol.ellipsis_circle');
}

export function xopcCloseIcon(): Resource {
  return $r('sys.symbol.xmark');
}
