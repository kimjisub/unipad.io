import { getTheme } from '@/lib/unipack/storage';
import { loadThemeFromZip, releaseThemeUrls, type ThemeAssets } from '@/lib/unipack/ThemeManager';

/** Saved theme id to its pictures, or null when the theme could not be read; absent until it was tried. */
export type ThemePreviews = ReadonlyMap<string, ThemeAssets | null>;

const NONE: ThemePreviews = new Map();

interface ThemePreviewSource {
  read: (id: string) => Promise<ThemeAssets | null>;
  release: (theme: ThemeAssets) => void;
}

const savedThemes: ThemePreviewSource = {
  read: async (id) => {
    const saved = await getTheme(id);
    return saved ? loadThemeFromZip(saved.zipData) : null;
  },
  release: releaseThemeUrls,
};

/**
 * Holds the pictures of the themes on screen. Archives are read one at a time, since each is held in
 * memory whole while it unpacks, and a theme's pictures are let go as soon as it is no longer shown,
 * also when its read ends after that.
 */
export function createThemePreviews({ read, release }: ThemePreviewSource = savedThemes) {
  let shown: readonly string[] = [];
  let previews = NONE;
  let reading = false;
  const listeners = new Set<() => void>();
  const update = (next: ThemePreviews) => {
    previews = next;
    for (const listener of listeners) listener();
  };

  const readNext = async () => {
    if (reading) return;
    reading = true;
    for (;;) {
      const id = shown.find((candidate) => !previews.has(candidate));
      if (id === undefined) break;
      const theme = await read(id).catch(() => null);
      if (shown.includes(id)) update(new Map(previews).set(id, theme));
      else if (theme) release(theme);
    }
    reading = false;
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => previews,
    /** Reads the themes not read yet and lets go of those left out; an empty list lets go of all. */
    show: (ids: readonly string[]) => {
      shown = ids;
      const gone = [...previews].filter(([id]) => !ids.includes(id));
      if (gone.length > 0) {
        update(new Map([...previews].filter(([id]) => ids.includes(id))));
        for (const [, theme] of gone) if (theme) release(theme);
      }
      void readNext();
    },
  };
}
