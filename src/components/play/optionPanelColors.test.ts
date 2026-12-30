import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  DEFAULT_MENU,
  MIN_GRAPHIC_CONTRAST,
  MIN_TEXT_CONTRAST,
  menuAccent,
  optionPanelColors,
  panelInk,
} from './optionPanelColors';

const ACCENT = '#414F66';

// An independent WCAG 2 check of what the panel shows: a colour over the panel, the panel over the
// half-black dimming, over a black or a white play screen.
type Rgb = [number, number, number];
const rgbOf = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const mix = (top: Rgb, alpha: number, bottom: Rgb): Rgb => top.map((c, i) => c * alpha + bottom[i] * (1 - alpha)) as Rgb;
const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgb, b: Rgb) => {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const screens = (optionWindow: string): Rgb[] =>
  ([[0, 0, 0], [255, 255, 255]] as Rgb[]).map((screen) => mix(rgbOf(optionWindow), 0.94, mix([0, 0, 0], 0.5, screen)));

/** `#rrggbb`, `#rrggbbaa`, `rgba(…)` or the panel's content colour at an opacity, as [colour, opacity]. */
function resolve(css: string, ink: string): [Rgb, number] {
  const inkMix = /^rgb\(var\(--panel-ink-rgb\) \/ ([\d.]+)\)$/.exec(css);
  if (inkMix) return [rgbOf(ink), Number(inkMix[1])];
  const rgba = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(css);
  if (rgba) return [[1, 2, 3].map((i) => Number(rgba[i])) as Rgb, Number(rgba[4])];
  return [rgbOf(css), css.length === 9 ? parseInt(css.slice(7), 16) / 255 : 1];
}

/**
 * The lowest contrast `css` has against what is right behind it, over every possible play screen:
 * the panel, then each of `under` laid on it from the bottom up.
 */
function worst(optionWindow: string, css: string, ink: string, under: string | string[] = []): number {
  const [color, alpha] = resolve(css, ink);
  return Math.min(...screens(optionWindow).map((panel) => {
    const behind = [under].flat().reduce((below, layer) => {
      const [base, baseAlpha] = resolve(layer, ink);
      return mix(base, baseAlpha, below);
    }, panel);
    return ratio(mix(color, alpha, behind), behind);
  }));
}

test('without a theme options panel colour the menu has the player surfaces, with cyan only on what is on', () => {
  assert.deepEqual(optionPanelColors(undefined, menuAccent('#414F66')), {
    background: '#161e2b', ink: '#ffffff', inkSecondary: '#a6b4c9',
    control: '#2e3a4e', controlHover: '#3a485f', controlInk: '#ffffff', controlIcon: '#a6b4c9',
    here: '#00b8d4', on: '#00b8d4', onIcon: '#161e2b', sliderRest: '#414f66',
  });
});

test('the menu surfaces are the ones globals.css gives the player', () => {
  const css = readFileSync('src/app/globals.css', 'utf8');
  const variables = { background: 'background', ink: 'foreground', inkSecondary: 'muted-foreground', control: 'control', controlHover: 'control-hover', sliderRest: 'line', accent: 'secondary' } as const;
  for (const [key, name] of Object.entries(variables)) {
    assert.equal(new RegExp(`--${name}: (#\\w{6});`).exec(css)?.[1].toLowerCase(), DEFAULT_MENU[key as keyof typeof variables], key);
  }
});

test('a theme that sets only its accent keeps the menu surfaces and has that accent on what is on, moved until it shows', () => {
  assert.equal(menuAccent('#ff9800'), '#ff9800');
  assert.equal(menuAccent(undefined), DEFAULT_MENU.accent);
  const orange = optionPanelColors(undefined, '#ff9800');
  assert.equal(orange.background, DEFAULT_MENU.background);
  assert.equal(orange.on, '#ff9800');
  const over = (css: string, base: string) => ratio(rgbOf(css), rgbOf(base));
  for (const accent of ['#000000', '#414F67', '#161e2b', '#2e3a4e']) {
    const { on, onIcon, here } = optionPanelColors(undefined, accent);
    assert.ok(over(on, DEFAULT_MENU.background) >= MIN_GRAPHIC_CONTRAST, `${accent}: on ${on}`);
    assert.ok(over(onIcon, on) >= MIN_GRAPHIC_CONTRAST, `${accent}: icon ${onIcon} on ${on}`);
    for (const fill of [DEFAULT_MENU.control, DEFAULT_MENU.controlHover]) assert.ok(over(here, fill) >= MIN_GRAPHIC_CONTRAST, `${accent}: here ${here} on ${fill}`);
  }
});

test('a theme options panel colour is drawn at 94% opacity, as the apps draw it', () => {
  assert.equal(optionPanelColors('#424242', ACCENT).background, 'rgba(66, 66, 66, 0.94)');
});

test('an eight-digit theme colour is drawn at 94% opacity too, its own opacity replaced as the Android app does', () => {
  assert.equal(optionPanelColors('#ff000080', ACCENT).background, 'rgba(255, 0, 0, 0.94)');
});

test('panel content turns dark on a light theme background and stays white on a dark one', () => {
  assert.equal(optionPanelColors('#ffffff', ACCENT).ink, '#161e2b');
  assert.equal(optionPanelColors('#ffeb3b', ACCENT).ink, '#161e2b');
  assert.equal(optionPanelColors('#424242', ACCENT).ink, '#ffffff');
  assert.equal(optionPanelColors('#0d47a1', ACCENT).ink, '#ffffff');
});

test('a nearly transparent light colour is drawn as the opaque light panel its dark content is picked for', () => {
  const colors = optionPanelColors('#ffffff10', ACCENT);
  assert.equal(colors.background, 'rgba(255, 255, 255, 0.94)');
  assert.equal(colors.ink, '#161e2b');
});

test('on a dark panel colours that already read keep their exact values', () => {
  assert.deepEqual(optionPanelColors('#000000', '#4FC3F7'), {
    background: 'rgba(0, 0, 0, 0.94)', ink: '#ffffff', inkSecondary: panelInk(65),
    control: panelInk(12), controlHover: panelInk(18), controlInk: '#ffffff', controlIcon: panelInk(70),
    here: '#4FC3F7', on: '#4FC3F7', onIcon: '#161e2b', sliderRest: panelInk(25),
  });
});

test('an accent that is lost on a white panel darkens only as far as 3:1', () => {
  const { on, ink } = optionPanelColors('#ffffff', DEFAULT_MENU.accent);
  assert.ok(worst('#ffffff', DEFAULT_MENU.accent, ink) < MIN_GRAPHIC_CONTRAST, 'the cyan already showed on white');
  assert.ok(worst('#ffffff', on, ink) >= MIN_GRAPHIC_CONTRAST, `${on} on white`);
  assert.ok(worst('#ffffff', on, ink) < MIN_GRAPHIC_CONTRAST + 0.2, `${on} moved further than needed`);
});

const PANELS = ['#ffffff', '#ffeb3b', '#777777', '#424242', '#0d47a1', '#2196f3', '#808080', '#9e9e9e'];

/** Mid greys where neither black nor white reaches 4.5:1 over both screens; white, the better one, is kept. */
const NO_READABLE_TEXT = new Set(['#777777']);

test('panel text reaches 4.5:1 over any play screen, or is the best black or white where none can', () => {
  for (const panel of PANELS) {
    const { ink, inkSecondary } = optionPanelColors(panel, ACCENT);
    if (NO_READABLE_TEXT.has(panel)) {
      assert.equal(ink, '#ffffff');
      assert.ok(worst(panel, '#ffffff', ink) >= worst(panel, '#000000', ink), `${panel}: black reads better`);
      continue;
    }
    assert.ok(worst(panel, ink, ink) >= MIN_TEXT_CONTRAST, `${panel}: text ${ink}`);
    assert.ok(worst(panel, inkSecondary, ink) >= MIN_TEXT_CONTRAST, `${panel}: secondary text ${inkSecondary}`);
  }
});

/** Colours where the hover fill pulls the panel past the middle, so what is drawn on it could flip between light and dark. */
const ALL_PANELS = ['#000000', ...PANELS, '#666666', '#1565c0', '#1976d2', '#f44336', '#e91e63', '#607d8b'];
const ACCENTS = [ACCENT, DEFAULT_MENU.accent, '#ffeb3b', '#ff00ff80'];

test('marks for a control or its state reach 3:1 on every panel colour, at rest and hovered', () => {
  for (const panel of ALL_PANELS) {
    for (const accent of ACCENTS) {
      const { ink, on, onIcon, here, control, controlHover, controlIcon } = optionPanelColors(panel, accent);
      assert.ok(worst(panel, on, ink) >= MIN_GRAPHIC_CONTRAST, `${panel}/${accent}: on ${on}`);
      assert.ok(worst(panel, onIcon, ink, on) >= MIN_GRAPHIC_CONTRAST, `${panel}/${accent}: icon ${onIcon} on ${on}`);
      for (const fill of [control, controlHover]) {
        assert.ok(worst(panel, here, ink, fill) >= MIN_GRAPHIC_CONTRAST, `${panel}/${accent}: current mode ${here} on ${fill}`);
        assert.ok(worst(panel, controlIcon, ink, fill) >= MIN_GRAPHIC_CONTRAST, `${panel}: icon ${controlIcon} on ${fill}`);
      }
    }
  }
});

test('text on the filled rows and buttons reaches 4.5:1 on every panel colour, at rest and hovered', () => {
  for (const panel of PANELS) {
    if (NO_READABLE_TEXT.has(panel)) continue;
    const { ink, control, controlHover, controlInk } = optionPanelColors(panel, ACCENT);
    for (const fill of [control, controlHover]) assert.ok(worst(panel, controlInk, ink, fill) >= MIN_TEXT_CONTRAST, `${panel}: ${controlInk} on ${fill}`);
  }
});

test('faint content that already reads keeps its value, and the rest moves only as far as needed', () => {
  assert.equal(optionPanelColors('#000000', ACCENT).inkSecondary, panelInk(65));
  assert.equal(optionPanelColors('#ffffff', ACCENT).control, panelInk(12));
  const { ink, inkSecondary } = optionPanelColors('#2196f3', ACCENT);
  assert.ok(worst('#2196f3', panelInk(65), ink) < MIN_TEXT_CONTRAST, 'the faint text already read on blue');
  assert.ok(worst('#2196f3', inkSecondary, ink) < MIN_TEXT_CONTRAST + 0.3, `${inkSecondary} moved further than needed`);
});

test('on a mid grey the fill behind text is thinned so the text can read, as the Android app thins its fills', () => {
  const { ink, control, controlInk } = optionPanelColors('#808080', ACCENT);
  assert.ok(worst('#808080', ink, ink, panelInk(12)) < MIN_TEXT_CONTRAST, 'the text already read on the full fill');
  assert.notEqual(control, panelInk(12));
  assert.ok(worst('#808080', controlInk, ink, control) >= MIN_TEXT_CONTRAST, `${controlInk} on ${control}`);
});
