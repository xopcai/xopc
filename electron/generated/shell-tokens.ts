// GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens.
export type ShellColorScheme = 'default' | 'porcelain' | 'emerald' | 'clay';
export type ShellThemeMode = 'light' | 'dark';

export const SHELL_FONT_SANS = "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"SF Pro Display\", \"Segoe UI\", Roboto, \"PingFang SC\", \"HarmonyOS Sans\", \"Hiragino Sans GB\", \"Noto Sans CJK SC\", \"Microsoft YaHei\", sans-serif";
export const SHELL_FONT_MONO = "ui-monospace, \"SF Mono\", SFMono-Regular, Menlo, Monaco, Consolas, monospace";

export const SHELL_PALETTES = {
  "default": {
    "light": {
      "surface": {
        "canvas": "#F2F4F7",
        "rail": "#E9EDF3",
        "panel": "#FFFFFF",
        "overlay": "#FFFFFF",
        "grouped": "#F7F9FC",
        "inset": "#E0E6EF",
        "hover": "#E6EBF2",
        "active": "#DCE3EE"
      },
      "text": {
        "fg": "#111827",
        "muted": "#475569",
        "subtle": "#526074",
        "disabled": "#94A3B8"
      },
      "edge": {
        "subtle": "#ECEFF4",
        "default": "#DCE2EC",
        "strong": "#C4CEDC"
      },
      "accent": {
        "solid": "#2F5EF6",
        "hover": "#244FE0",
        "active": "#1D42C7",
        "soft": "#E8F0FF",
        "fg": "#224FE0",
        "on": "#FFFFFF"
      },
      "chat": {
        "userBubble": "#D3E0F2",
        "assistantBubble": "#FFFFFF",
        "card": "#FFFFFF",
        "reactionFill": "#FFFFFF"
      },
      "brand": {
        "loopIndigo": "#5B57FF",
        "momentumCyan": "#2ED8FF"
      },
      "chrome": {
        "appBg": "linear-gradient(var(--color-surface-rail), var(--color-surface-rail))",
        "sidebarBg": "linear-gradient(var(--color-surface-rail), var(--color-surface-rail))"
      }
    },
    "dark": {
      "surface": {
        "canvas": "#14171C",
        "rail": "#111318",
        "panel": "#1B1F26",
        "overlay": "#20252D",
        "grouped": "#171B21",
        "inset": "#242933",
        "hover": "#262C37",
        "active": "#323B4A"
      },
      "text": {
        "fg": "#F4F6F8",
        "muted": "#B8BEC8",
        "subtle": "#9099A8",
        "disabled": "#626B78"
      },
      "edge": {
        "subtle": "#252932",
        "default": "#323844",
        "strong": "#465061"
      },
      "accent": {
        "solid": "#6F91FF",
        "hover": "#86A3FF",
        "active": "#5A7EF0",
        "soft": "#1E2A48",
        "fg": "#A8BCFF",
        "on": "#0E1320"
      },
      "chat": {
        "userBubble": "#2A364B",
        "assistantBubble": "#242933",
        "card": "#222730",
        "reactionFill": "#384660"
      },
      "brand": {
        "loopIndigo": "#7B78FF",
        "momentumCyan": "#64E3FF"
      },
      "chrome": {
        "appBg": "linear-gradient(var(--color-surface-rail), var(--color-surface-rail))",
        "sidebarBg": "linear-gradient(var(--color-surface-rail), var(--color-surface-rail))"
      }
    }
  },
  "porcelain": {
    "light": {
      "surface": {
        "canvas": "#F5EFE6",
        "rail": "#EDE4D8",
        "panel": "#FFFCF7",
        "overlay": "#FFFCF7",
        "grouped": "#F1EAE0",
        "inset": "#E5D9CC",
        "hover": "#ECE2D6",
        "active": "#E3D4C6"
      },
      "text": {
        "fg": "#352E2A",
        "muted": "#5F544D",
        "subtle": "#63554B",
        "disabled": "#A3958B"
      },
      "edge": {
        "subtle": "#EDE5DC",
        "default": "#DFD5CA",
        "strong": "#CCBCAE"
      },
      "accent": {
        "solid": "#8C4D3B",
        "hover": "#7A4131",
        "active": "#683527",
        "soft": "#EFE1D7",
        "fg": "#7D4231",
        "on": "#FFFCF7"
      },
      "chat": {
        "userBubble": "#E7DDD1",
        "assistantBubble": "#FFFCF7",
        "card": "#F7F1E8",
        "reactionFill": "#FFFCF7"
      },
      "brand": {
        "loopIndigo": "#98777D",
        "momentumCyan": "#526D80"
      },
      "chrome": {
        "appBg": "radial-gradient(circle at 0% 0%, #E9D8C8 0%, transparent 48%), radial-gradient(circle at 100% 0%, #E6D3D0 0%, transparent 44%), #F5EFE6",
        "sidebarBg": "radial-gradient(circle at 0% 0%, #E9D8C8 0%, transparent 56%), #EDE4D8"
      }
    },
    "dark": {
      "surface": {
        "canvas": "#211C19",
        "rail": "#1C1815",
        "panel": "#2B2420",
        "overlay": "#332B26",
        "grouped": "#251F1B",
        "inset": "#3A3029",
        "hover": "#3D322B",
        "active": "#4E3E34"
      },
      "text": {
        "fg": "#F3EAE1",
        "muted": "#C5B5A8",
        "subtle": "#B09F92",
        "disabled": "#7E7065"
      },
      "edge": {
        "subtle": "#372E28",
        "default": "#4A3E35",
        "strong": "#685648"
      },
      "accent": {
        "solid": "#D8A38F",
        "hover": "#E5B6A4",
        "active": "#C48F7B",
        "soft": "#47372F",
        "fg": "#E6B4A0",
        "on": "#211C19"
      },
      "chat": {
        "userBubble": "#4B382D",
        "assistantBubble": "#3A3029",
        "card": "#302822",
        "reactionFill": "#614A3E"
      },
      "brand": {
        "loopIndigo": "#C5A4AB",
        "momentumCyan": "#A1B9CA"
      },
      "chrome": {
        "appBg": "radial-gradient(circle at 0% 0%, #382B23 0%, transparent 48%), radial-gradient(circle at 100% 0%, #37282C 0%, transparent 44%), #211C19",
        "sidebarBg": "radial-gradient(circle at 0% 0%, #382B23 0%, transparent 56%), #1C1815"
      }
    }
  },
  "emerald": {
    "light": {
      "surface": {
        "canvas": "#EBF6EF",
        "rail": "#E0F0E6",
        "panel": "#FFFFFF",
        "overlay": "#FFFFFF",
        "grouped": "#F0FAF3",
        "inset": "#D4EBDC",
        "hover": "#DCF2E4",
        "active": "#C8EAD5"
      },
      "text": {
        "fg": "#052E16",
        "muted": "#166534",
        "subtle": "#2D6A4A",
        "disabled": "#7AB893"
      },
      "edge": {
        "subtle": "#DDF3E4",
        "default": "#B8E4C7",
        "strong": "#86D4A3"
      },
      "accent": {
        "solid": "#087446",
        "hover": "#065F39",
        "active": "#054E2F",
        "soft": "#D3F4E2",
        "fg": "#06663D",
        "on": "#FFFFFF"
      },
      "chat": {
        "userBubble": "#D8EAE0",
        "assistantBubble": "#FFFFFF",
        "card": "#F4FBF6",
        "reactionFill": "#FFFFFF"
      },
      "brand": {
        "loopIndigo": "#2B7A69",
        "momentumCyan": "#14B8A6"
      },
      "chrome": {
        "appBg": "linear-gradient(160deg, color-mix(in oklab, var(--color-surface-rail), var(--color-accent) 4%) 0%, var(--color-surface-rail) 60%)",
        "sidebarBg": "linear-gradient(var(--color-surface-rail), var(--color-surface-rail))"
      }
    },
    "dark": {
      "surface": {
        "canvas": "#070D0A",
        "rail": "#040806",
        "panel": "#121A16",
        "overlay": "#17221C",
        "grouped": "#0C130F",
        "inset": "#1F2B24",
        "hover": "#202E26",
        "active": "#1A4736"
      },
      "text": {
        "fg": "#D8FBE7",
        "muted": "#74E3B4",
        "subtle": "#59C598",
        "disabled": "#2D6B4F"
      },
      "edge": {
        "subtle": "#162A1F",
        "default": "#1F4230",
        "strong": "#2B5C43"
      },
      "accent": {
        "solid": "#3AD296",
        "hover": "#5CE0AC",
        "active": "#28BA81",
        "soft": "#0E3C2D",
        "fg": "#78E4B8",
        "on": "#04160E"
      },
      "chat": {
        "userBubble": "#1E3A2D",
        "assistantBubble": "#1F2B24",
        "card": "#16241D",
        "reactionFill": "#2A4F3E"
      },
      "brand": {
        "loopIndigo": "#58C4AE",
        "momentumCyan": "#5EEAD4"
      },
      "chrome": {
        "appBg": "linear-gradient(160deg, color-mix(in oklab, var(--color-surface-rail), var(--color-accent) 8%) 0%, var(--color-surface-rail) 60%)",
        "sidebarBg": "linear-gradient(var(--color-surface-rail), var(--color-surface-rail))"
      }
    }
  },
  "clay": {
    "light": {
      "surface": {
        "canvas": "#F5EDE1",
        "rail": "#ECE1D2",
        "panel": "#FFFFFF",
        "overlay": "#FFFEFB",
        "grouped": "#F8F1E7",
        "inset": "#E6DBCA",
        "hover": "#EFE5D6",
        "active": "#E5D8C5"
      },
      "text": {
        "fg": "#141210",
        "muted": "#544D42",
        "subtle": "#5E5549",
        "disabled": "#A89F92"
      },
      "edge": {
        "subtle": "#EEE6DA",
        "default": "#DFD5C7",
        "strong": "#C9BDAE"
      },
      "accent": {
        "solid": "#6E502C",
        "hover": "#593F21",
        "active": "#483219",
        "soft": "#EFE6D6",
        "fg": "#634726",
        "on": "#FFFFFF"
      },
      "chat": {
        "userBubble": "#E6DDD0",
        "assistantBubble": "#FFFFFF",
        "card": "#F8F2E8",
        "reactionFill": "#FFFFFF"
      },
      "brand": {
        "loopIndigo": "#8A6A4A",
        "momentumCyan": "#4E827B"
      },
      "chrome": {
        "appBg": "linear-gradient(160deg, color-mix(in oklab, var(--color-surface-rail), var(--color-accent) 4%) 0%, var(--color-surface-rail) 60%)",
        "sidebarBg": "linear-gradient(var(--color-surface-rail), var(--color-surface-rail))"
      }
    },
    "dark": {
      "surface": {
        "canvas": "#0C1A1A",
        "rail": "#081313",
        "panel": "#172828",
        "overlay": "#1F3333",
        "grouped": "#122121",
        "inset": "#233737",
        "hover": "#253B3B",
        "active": "#335751"
      },
      "text": {
        "fg": "#FFF9EE",
        "muted": "#A6D4C6",
        "subtle": "#8EB8AC",
        "disabled": "#4F6B64"
      },
      "edge": {
        "subtle": "#1D3131",
        "default": "#294040",
        "strong": "#3B5757"
      },
      "accent": {
        "solid": "#FFB084",
        "hover": "#FFC4A2",
        "active": "#EE9A6B",
        "soft": "#223E3D",
        "fg": "#FFC29E",
        "on": "#0C1A1A"
      },
      "chat": {
        "userBubble": "#27433E",
        "assistantBubble": "#233737",
        "card": "#1B2E2D",
        "reactionFill": "#365C55"
      },
      "brand": {
        "loopIndigo": "#D2A68C",
        "momentumCyan": "#7AC7BA"
      },
      "chrome": {
        "appBg": "linear-gradient(160deg, color-mix(in oklab, var(--color-surface-rail), var(--color-accent) 7%) 0%, var(--color-surface-rail) 60%)",
        "sidebarBg": "linear-gradient(var(--color-surface-rail), var(--color-surface-rail))"
      }
    }
  }
} as const;

export const SHELL_STATUS = {
  "light": {
    "success": {
      "fg": "#176141",
      "solid": "#1E8E5A",
      "soft": "#E6F5EC"
    },
    "warning": {
      "fg": "#734600",
      "solid": "#D9820B",
      "soft": "#FFF2D2"
    },
    "danger": {
      "fg": "#A12632",
      "solid": "#D63B47",
      "soft": "#FDECEC"
    },
    "scrim": {
      "css": "rgb(0 0 0 / 0.38)",
      "argb": "#61000000",
      "alpha": 0.38
    },
    "terminal": "#FFFFFF",
    "checkboxAccent": "#3F4856"
  },
  "dark": {
    "success": {
      "fg": "#66D89A",
      "solid": "#2CCB7F",
      "soft": "#1A2F24"
    },
    "warning": {
      "fg": "#FFBC63",
      "solid": "#FFB84D",
      "soft": "#352C22"
    },
    "danger": {
      "fg": "#FF8383",
      "solid": "#FF5D5D",
      "soft": "#382124"
    },
    "scrim": {
      "css": "rgb(0 0 0 / 0.48)",
      "argb": "#7A000000",
      "alpha": 0.48
    },
    "terminal": "#181818",
    "checkboxAccent": "#7A8596"
  }
} as const;

export const SHELL_RADII = {
  "default": {
    "xs": 6,
    "sm": 8,
    "md": 10,
    "lg": 14,
    "xl": 18,
    "composer": 22,
    "pill": 9999
  },
  "porcelain": {
    "xs": 6,
    "sm": 8,
    "md": 10,
    "lg": 14,
    "xl": 18,
    "composer": 22,
    "pill": 9999
  },
  "emerald": {
    "xs": 5,
    "sm": 6,
    "md": 8,
    "lg": 11,
    "xl": 14,
    "composer": 18,
    "pill": 9999
  },
  "clay": {
    "xs": 7,
    "sm": 10,
    "md": 12,
    "lg": 17,
    "xl": 22,
    "composer": 26,
    "pill": 9999
  }
} as const;

export const SHELL_SHADOWS = {
  "light": {
    "surface": "0 1px 2px rgb(17 24 39 / 0.04), 0 4px 14px rgb(17 24 39 / 0.03)",
    "elevated": "0 2px 10px rgb(17 24 39 / 0.06), 0 8px 26px rgb(17 24 39 / 0.05)",
    "float": "0 8px 24px rgb(17 24 39 / 0.08), 0 18px 46px rgb(17 24 39 / 0.07)",
    "popover": "0 10px 30px rgb(17 24 39 / 0.1), 0 2px 10px rgb(17 24 39 / 0.06)"
  },
  "dark": {
    "surface": "0 0 0 1px rgb(255 255 255 / 0.045)",
    "elevated": "0 10px 30px rgb(0 0 0 / 0.32), 0 0 0 1px rgb(255 255 255 / 0.05)",
    "float": "0 16px 48px rgb(0 0 0 / 0.4), 0 0 0 1px rgb(255 255 255 / 0.055)",
    "popover": "0 18px 54px rgb(0 0 0 / 0.38), 0 0 0 1px rgb(255 255 255 / 0.06)"
  }
} as const;

export function normalizeShellColorScheme(value: unknown): ShellColorScheme {
  if (value === 'porcelain' || value === 'emerald' || value === 'clay') {
    return value;
  }
  return 'default';
}

export function getShellWindowBackground(scheme: ShellColorScheme, isDark: boolean): string {
  return SHELL_PALETTES[scheme][isDark ? 'dark' : 'light'].surface.canvas;
}

export function getShellTitlebarSymbolColor(scheme: ShellColorScheme, isDark: boolean): string {
  return SHELL_PALETTES[scheme][isDark ? 'dark' : 'light'].text.muted;
}
