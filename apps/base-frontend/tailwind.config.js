/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './qr.html', './taller.html', './coordinacion.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      boxShadow: {
        '2xs': '0 1px 2px 0 rgba(15, 23, 42, 0.06)',
        xs: '0 1px 3px 0 rgba(15, 23, 42, 0.08), 0 1px 2px -1px rgba(15, 23, 42, 0.06)',
        card: '0 1px 3px 0 rgba(15, 23, 42, 0.10), 0 1px 2px -1px rgba(15, 23, 42, 0.06)',
      },
      fontFamily: {
        plate: ['"FE-Font"', '"FE-FONT"', 'monospace'],
        sans: ['Roboto', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"IBM Plex Mono"', '"Roboto Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        numeric: ['"IBM Plex Mono"', '"Roboto Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        circuitNum: ['"IBM Plex Mono"', '"Roboto Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        notes: ['Roboto', 'system-ui', '-apple-system', 'sans-serif'],
        helvetica: ['Roboto', 'system-ui', '-apple-system', 'sans-serif'],
        roboto: ['Roboto', 'system-ui', '-apple-system', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
