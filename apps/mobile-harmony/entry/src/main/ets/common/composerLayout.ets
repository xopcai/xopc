// Keep logical sizes aligned with mobile-retired cross-platform client's composer-layout and ChatComposer.
export const COMPOSER_INPUT_MIN: number = 40;
export const COMPOSER_INPUT_MAX: number = 120;
export const COMPOSER_TOOL_SIZE: number = 36;
export const COMPOSER_ADD_ACTION_SIZE_VP: number = 44;
export const ROOT_DOCK_HORIZONTAL_PADDING_VP: number = 12;
export const ROOT_DOCK_TOP_PADDING_VP: number = 4;
export const ROOT_DOCK_KEYBOARD_SPACING_VP: number = 6;
export const ROOT_COMPOSER_VERTICAL_PADDING_VP: number = 2;
export const ROOT_DOCK_CONTROL_HEIGHT_VP: number = COMPOSER_ADD_ACTION_SIZE_VP + ROOT_COMPOSER_VERTICAL_PADDING_VP * 2;

export function composerExpanded(text: string, files: number, refs: number, palette: boolean): boolean {
  return text.length > 0 || files > 0 || refs > 0 || palette;
}

export function composerHasPayload(text: string, files: number, refs: number): boolean {
  return text.trim().length > 0 || files > 0 || refs > 0;
}

export function xopcBottomDockInset(rootTab: boolean, searchOpen: boolean, bottomChromeInset: number): number {
  return searchOpen || !rootTab ? 0 : bottomChromeInset;
}
