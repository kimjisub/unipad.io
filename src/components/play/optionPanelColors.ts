import { fadeThemeColor, getDefaultTheme, themeColorChannels, type ThemeColorChannels as Color } from '@/lib/unipack/ThemeManager';

/**
 * The play screen's own menu, used when the theme sets no `option_window`: the player's surfaces from
 * globals.css, and its cyan for what is on where the theme sets no `option_window_checkbox` either.
 */
export const DEFAULT_MENU = {
  background: '#161e2b',
  ink: '#ffffff',
  inkSecondary: '#a6b4c9',
  control: '#2e3a4e',
  controlHover: '#3a485f',
  sliderRest: '#414f66',
  accent: '#00b8d4',
} as const;

/** The theme's own accent, or the menu's where the theme leaves `option_window_checkbox` at the built-in colour. */
export const menuAccent = (optionWindowCheckbox: string | undefined) =>
  !optionWindowCheckbox || optionWindowCheckbox === getDefaultTheme().colors.optionWindowCheckbox ? DEFAULT_MENU.accent : optionWindowCheckbox;

/** The apps draw a theme's `option_window` at 94% opacity. */
const OPTION_PANEL_OPACITY = 0.94;

const LIGHT_INK = '#ffffff';
const DARK_INK = '#161e2b';

/** WCAG AA contrast for text, and for icons and marks that stand for a control or its state. */
export const MIN_TEXT_CONTRAST = 4.5;
export const MIN_GRAPHIC_CONTRAST = 3;

/**
 * The panel's content colour at `percent` opacity, from its channels (`--panel-ink-rgb`, set on the
 * panel beside `--panel-ink`): color-mix() is missing before Chrome 111, Safari 16.2 and Firefox 113.
 */
export const panelInk = (percent: number) => `rgb(var(--panel-ink-rgb) / ${percent / 100})`;

const SECONDARY_TEXT_PERCENT = 65;
const CONTROL_PERCENT = 12;
const CONTROL_HOVER_PERCENT = 18;
const CONTROL_ICON_PERCENT = 70;
const SLIDER_REST_PERCENT = 25;

export interface OptionPanelColors {
  background: string;
  /** Titles and the labels of what is on. */
  ink: string;
  /** Everything else written on the panel. */
  inkSecondary: string;
  /** Behind round toggles that are off, the current mode's row and the buttons, at rest and hovered. */
  control: string;
  controlHover: string;
  /** Text and icons on that fill. */
  controlInk: string;
  controlIcon: string;
  /** The current mode's icon on that fill. */
  here: string;
  /** A toggle that is on (and the filled part of the volume slider), and its icon. */
  on: string;
  onIcon: string;
  sliderRest: string;
}

const BLACK: Color = { r: 0, g: 0, b: 0, alpha: 1 };
const WHITE: Color = { r: 255, g: 255, b: 255, alpha: 1 };
/** The dimming laid over the play screen behind the menu's columns. */
const SCRIM: Color = { ...BLACK, alpha: 0.5 };

const channels = (color: string): Color => themeColorChannels(color) ?? BLACK;

/** The content colour (`#rrggbb`) as the space-separated channels `panelInk` reads from `--panel-ink-rgb`. */
export const panelInkChannels = (ink: string) => {
  const { r, g, b } = channels(ink);
  return `${r} ${g} ${b}`;
};
const withAlpha = (color: Color, alpha: number): Color => ({ ...color, alpha: color.alpha * alpha });

function over(top: Color, bottom: Color): Color {
  const alpha = top.alpha + bottom.alpha * (1 - top.alpha);
  if (alpha === 0) return { ...BLACK, alpha: 0 };
  const mix = (t: number, b: number) => (t * top.alpha + b * bottom.alpha * (1 - top.alpha)) / alpha;
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), alpha };
}

const toLinear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** WCAG 2 relative luminance of an opaque colour. */
function luminance({ r, g, b }: Color): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(a: Color, b: Color): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Each opaque backdrop with `ink` at `percent` opacity laid over it. */
const tinted = (ink: Color, percent: number, backdrops: Color[]) =>
  backdrops.map((backdrop) => over(withAlpha(ink, percent / 100), backdrop));

/** The lowest contrast `color`, drawn over each opaque backdrop, has against it. */
function worstContrast(color: Color, backdrops: Color[]): number {
  return Math.min(...backdrops.map((backdrop) => contrastRatio(over(color, backdrop), backdrop)));
}

/**
 * What the panel can look like on screen: its colour over the dimming, over the darkest and the
 * lightest play screen a theme can put behind it.
 */
function backdropsOf(panel: Color): Color[] {
  return [BLACK, WHITE].map((screen) => over(panel, over(SCRIM, screen)));
}

type Lab = [number, number, number];

function toOklab({ r, g, b }: Color): Lab {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, a, b]: Lab): Color {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channel = (c: number) => Math.round(Math.min(255, Math.max(0, fromLinear(c))));
  return {
    r: channel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: channel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: channel(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    alpha: 1,
  };
}

const READABLE_STEPS = 50;

/**
 * Null when `color` already reaches `minRatio` on every backdrop. Otherwise the colour moved towards
 * `towards`, or else black or white, whichever the backdrops contrast with more, only as far as
 * needed, in a space where only its lightness changes, so it keeps its hue. Where no step gets there
 * the result is that black or white. This is the Android app's rule for its options panel.
 */
function readableOn(color: Color, backdrops: Color[], minRatio: number, towards?: Color): Color | null {
  if (worstContrast(color, backdrops) >= minRatio) return null;
  const target = towards ?? [BLACK, WHITE].reduce((best, c) => (worstContrast(c, backdrops) > worstContrast(best, backdrops) ? c : best));
  const [from, to] = [toOklab(over(color, backdrops[0])), toOklab(target)];
  for (let step = 1; step <= READABLE_STEPS; step++) {
    const t = step / READABLE_STEPS;
    const candidate = fromOklab(from.map((v, i) => v + (to[i] - v) * t) as Lab);
    if (worstContrast(candidate, backdrops) >= minRatio) return candidate;
  }
  return target;
}

const hex = ({ r, g, b }: Color) => `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

/** `css` (whose channels are `color`) where it already reads on the backdrops, else its readable replacement. */
function readable(css: string, color: Color, backdrops: Color[], minRatio: number, towards?: Color): string {
  const moved = readableOn(color, backdrops, minRatio, towards);
  return moved ? hex(moved) : css;
}

const TRACK_STEPS = 24;

/**
 * The opacity of a tint of `ink` laid behind text, from `nominalPercent` down: on mid greys the tint
 * pulls the backdrop towards the text, so it is thinned just enough for `towards` to reach 4.5:1 on
 * it. Where even no tint falls short it keeps `nominalPercent`. This is the Android app's rule for
 * the fills on its options panel.
 */
function tintPercentUnder(ink: Color, towards: Color, backdrops: Color[], nominalPercent: number): number {
  for (let step = 0; step <= TRACK_STEPS; step++) {
    const percent = (nominalPercent * (TRACK_STEPS - step)) / TRACK_STEPS;
    if (worstContrast(towards, tinted(ink, percent, backdrops)) >= MIN_TEXT_CONTRAST) return percent;
  }
  return nominalPercent;
}

const directionOf = (color: Color) => (luminance(color) < 0.5 ? BLACK : WHITE);

/** `preferred` where it reaches `minRatio` on `fill` over every backdrop, else whichever of white or dark reads better there. */
function contentOn(fill: Color, backdrops: Color[], preferred: string, minRatio: number): string {
  const behind = backdrops.map((backdrop) => over(fill, backdrop));
  const contrast = (css: string) => worstContrast(channels(css), behind);
  if (contrast(preferred) >= minRatio) return preferred;
  return contrast(LIGHT_INK) >= contrast(DARK_INK) ? LIGHT_INK : DARK_INK;
}

/**
 * The menu colours for a loaded theme colour (`#rrggbb` or `#rrggbbaa`) and the accent (`menuAccent`):
 * the theme's `option_window` at 94% opacity, replacing any opacity of its own as the Android app
 * does, with content in whichever of white or dark reads better on it. As in the Android app, each
 * colour drawn on the panel keeps its value where it reads on every backdrop the panel can have (text
 * 4.5:1, marks 3:1) and is otherwise moved in lightness until it does; the fills behind text are
 * thinned on mid greys so that text can read, and what is drawn on them is measured on them.
 * Without a theme colour the menu has its own surfaces, and only the accent is measured.
 */
export function optionPanelColors(optionWindow: string | undefined, accent: string): OptionPanelColors {
  const accentColor = channels(accent);
  const accentOn = (backdrops: Color[], controls: Color[]) => {
    const on = readable(accent, accentColor, backdrops, MIN_GRAPHIC_CONTRAST);
    return {
      here: readable(accent, accentColor, controls, MIN_GRAPHIC_CONTRAST),
      on,
      onIcon: contentOn(channels(on), backdrops, DARK_INK, MIN_GRAPHIC_CONTRAST),
    };
  };
  if (!optionWindow) {
    const { background, ink, inkSecondary, control, controlHover, sliderRest } = DEFAULT_MENU;
    return {
      background, ink, inkSecondary, control, controlHover, controlInk: ink, controlIcon: inkSecondary, sliderRest,
      ...accentOn([channels(background)], [channels(control), channels(controlHover)]),
    };
  }

  const opaque = { ...channels(optionWindow), alpha: 1 };
  const backdrops = backdropsOf({ ...opaque, alpha: OPTION_PANEL_OPACITY });
  const content = contrastRatio(channels(DARK_INK), opaque) >= contrastRatio(channels(LIGHT_INK), opaque) ? DARK_INK : LIGHT_INK;
  const ink = readable(content, channels(content), backdrops, MIN_TEXT_CONTRAST);
  const inkColor = channels(ink);
  const towards = directionOf(inkColor);
  /** The content colour at `percent` where it reaches `minRatio` on `on`, else moved further from the panel. */
  const faintInk = (percent: number, minRatio: number, on = backdrops) =>
    readable(panelInk(percent), withAlpha(inkColor, percent / 100), on, minRatio, towards);
  const controlPercent = tintPercentUnder(inkColor, towards, backdrops, CONTROL_PERCENT);
  const hoverPercent = tintPercentUnder(inkColor, towards, backdrops, CONTROL_HOVER_PERCENT);
  const controls = [controlPercent, hoverPercent].flatMap((percent) => tinted(inkColor, percent, backdrops));

  return {
    background: fadeThemeColor(optionWindow.slice(0, 7), OPTION_PANEL_OPACITY),
    ink,
    inkSecondary: faintInk(SECONDARY_TEXT_PERCENT, MIN_TEXT_CONTRAST),
    control: panelInk(controlPercent),
    controlHover: panelInk(hoverPercent),
    controlInk: readable(ink, inkColor, controls, MIN_TEXT_CONTRAST, towards),
    controlIcon: faintInk(CONTROL_ICON_PERCENT, MIN_GRAPHIC_CONTRAST, controls),
    sliderRest: panelInk(SLIDER_REST_PERCENT),
    ...accentOn(backdrops, controls),
  };
}
