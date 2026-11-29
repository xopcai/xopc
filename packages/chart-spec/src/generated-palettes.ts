// GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens.
export type ChartColorScheme = 'default' | 'porcelain' | 'emerald' | 'clay';

export interface GeneratedChartColors {
  foreground: string;
  muted: string;
  border: string;
  background: string;
  accent: string;
}

export const GENERATED_CHART_EXTRA_SERIES = ["#659C95","#B49166","#927DAF"] as const;

export const GENERATED_CHART_PALETTES: Record<
  ChartColorScheme,
  { light: GeneratedChartColors; dark: GeneratedChartColors }
> = {
  "default": {
    "light": {
      "foreground": "#111827",
      "muted": "#475569",
      "border": "#DCE2EC",
      "background": "#FFFFFF",
      "accent": "#2F5EF6"
    },
    "dark": {
      "foreground": "#F4F6F8",
      "muted": "#B8BEC8",
      "border": "#323844",
      "background": "#1B1F26",
      "accent": "#6F91FF"
    }
  },
  "porcelain": {
    "light": {
      "foreground": "#352E2A",
      "muted": "#5F544D",
      "border": "#DFD5CA",
      "background": "#FFFCF7",
      "accent": "#8C4D3B"
    },
    "dark": {
      "foreground": "#F3EAE1",
      "muted": "#C5B5A8",
      "border": "#4A3E35",
      "background": "#2B2420",
      "accent": "#D8A38F"
    }
  },
  "emerald": {
    "light": {
      "foreground": "#052E16",
      "muted": "#166534",
      "border": "#B8E4C7",
      "background": "#FFFFFF",
      "accent": "#087446"
    },
    "dark": {
      "foreground": "#D8FBE7",
      "muted": "#74E3B4",
      "border": "#1F4230",
      "background": "#121A16",
      "accent": "#3AD296"
    }
  },
  "clay": {
    "light": {
      "foreground": "#141210",
      "muted": "#544D42",
      "border": "#DFD5C7",
      "background": "#FFFFFF",
      "accent": "#6E502C"
    },
    "dark": {
      "foreground": "#FFF9EE",
      "muted": "#A6D4C6",
      "border": "#294040",
      "background": "#172828",
      "accent": "#FFB084"
    }
  }
};

export function resolveGeneratedChartColors(scheme: string | undefined, dark: boolean): GeneratedChartColors {
  const normalized: ChartColorScheme =
    scheme === 'porcelain' || scheme === 'emerald' || scheme === 'clay' ? scheme : 'default';
  return GENERATED_CHART_PALETTES[normalized][dark ? 'dark' : 'light'];
}
