import type { Config } from 'tailwindcss'
import typography from '@tailwindcss/typography'
import plugin from 'tailwindcss/plugin'

// Opacity modifiers (e.g. `bg-card/50`) read each theme colour's channels (`--card-rgb` beside the
// hex `--card` in globals.css), not color-mix(), which browsers before Chrome 111, Safari 16.2 and
// Firefox 113 drop along with the whole declaration.
const withAlpha = (variable: string) => `rgb(var(${variable}-rgb) / <alpha-value>)`

const config: Config = {
  darkMode: ['class'],
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        background: withAlpha('--background'),
        foreground: withAlpha('--foreground'),
        primary: {
          DEFAULT: withAlpha('--primary'),
          foreground: withAlpha('--primary-foreground'),
        },
        secondary: {
          DEFAULT: withAlpha('--secondary'),
          foreground: withAlpha('--secondary-foreground'),
        },
        muted: {
          DEFAULT: withAlpha('--muted'),
          foreground: withAlpha('--muted-foreground'),
        },
        accent: {
          DEFAULT: withAlpha('--accent'),
          foreground: withAlpha('--accent-foreground'),
          hover: withAlpha('--accent-hover'),
          press: withAlpha('--accent-press'),
        },
        card: {
          DEFAULT: withAlpha('--card'),
          foreground: withAlpha('--card-foreground'),
        },
        rail: withAlpha('--rail'),
        well: withAlpha('--well'),
        surface: { DEFAULT: withAlpha('--surface'), high: withAlpha('--surface-high') },
        control: { DEFAULT: withAlpha('--control'), hover: withAlpha('--control-hover') },
        line: withAlpha('--line'),
        border: withAlpha('--border'),
        ring: withAlpha('--ring'),
        // Content colour of the play screen's options panel, set on the panel from its background.
        'panel-ink': withAlpha('--panel-ink'),
        // Its secondary text colour, which may be adjusted separately to stay readable.
        'panel-ink-secondary': 'var(--panel-ink-secondary)',
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'gradient-conic': 'conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))',
      },
      fontFamily: {
        // Only the web player defines --font-sans (`.font-inter` in globals.css); other pages fall back to the system font.
        sans: ['var(--font-sans, system-ui)', 'system-ui', 'sans-serif'],
        serif: ['var(--font-serif)', 'Georgia', 'serif'],
      },
      keyframes: {
        'fade-in-up': {
          '0%': { opacity: '0', transform: 'translateY(20px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in-scale': {
          '0%': { opacity: '0', transform: 'scale(0.9)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        'blob-1': {
          '0%, 100%': { 
            transform: 'translate(0, 0) scale(1) rotate(0deg)',
          },
          '25%': { 
            transform: 'translate(30px, -50px) scale(1.1) rotate(5deg)',
          },
          '50%': { 
            transform: 'translate(-20px, 20px) scale(0.95) rotate(-5deg)',
          },
          '75%': { 
            transform: 'translate(40px, 30px) scale(1.05) rotate(3deg)',
          },
        },
        'blob-2': {
          '0%, 100%': { 
            transform: 'translate(0, 0) scale(1) rotate(0deg)',
          },
          '25%': { 
            transform: 'translate(-40px, 30px) scale(1.15) rotate(-3deg)',
          },
          '50%': { 
            transform: 'translate(30px, -40px) scale(0.9) rotate(8deg)',
          },
          '75%': { 
            transform: 'translate(-20px, -30px) scale(1.1) rotate(-5deg)',
          },
        },
        'blob-3': {
          '0%, 100%': { 
            transform: 'translate(0, 0) scale(1) rotate(0deg)',
          },
          '25%': { 
            transform: 'translate(50px, 20px) scale(0.95) rotate(7deg)',
          },
          '50%': { 
            transform: 'translate(-30px, -50px) scale(1.1) rotate(-4deg)',
          },
          '75%': { 
            transform: 'translate(20px, 40px) scale(1.05) rotate(2deg)',
          },
        },
      },
      animation: {
        'fade-in-up': 'fade-in-up 0.5s ease-out forwards',
        'fade-in-scale': 'fade-in-scale 0.5s ease-out forwards',
        shimmer: 'shimmer 2s linear infinite',
        'blob-1': 'blob-1 25s ease-in-out infinite',
        'blob-2': 'blob-2 30s ease-in-out infinite',
        'blob-3': 'blob-3 35s ease-in-out infinite',
      },
    },
  },
  plugins: [
    typography,
    // For text whose size depends on how long it is in each language.
    plugin(({ addVariant }) => addVariant('lang-en', '&:lang(en)')),
  ],
}
export default config
