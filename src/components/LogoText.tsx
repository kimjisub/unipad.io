import Image from 'next/image';

/**
 * Under high contrast (forced colours) the page takes the theme's own colours, light or dark, but an image
 * keeps its own: the file's "PAD" stays white, so in a light theme it would vanish into the white page.
 * There the logo opts out of the repaint and keeps the site background behind it as a small rounded plate,
 * in light and dark high-contrast themes alike. Without high contrast nothing is added.
 */
const FORCED_COLORS_PLATE =
  'forced-colors:forced-color-adjust-none forced-colors:box-content forced-colors:rounded forced-colors:bg-background forced-colors:px-1.5 forced-colors:py-1';

/** The original logo file, mark and "UNIPAD" with white "PAD", as the top bar and the player show it. */
export function LogoText({ alt, width, height, className }: { alt: string; width: number; height: number; className: string }) {
  return (
    <Image
      src="/logo-text.svg"
      alt={alt}
      width={width}
      height={height}
      unoptimized
      className={`${className} ${FORCED_COLORS_PLATE}`}
      draggable={false}
    />
  );
}
