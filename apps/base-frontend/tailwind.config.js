/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './qr.html', './taller.html', './coordinacion.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        plate: ['"FE-Font"', '"FE-FONT"', 'monospace'],
        mono: ['"Share Tech Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        numeric: ['"Roboto Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        circuitNum: ['"IBM Plex Mono"', '"Share Tech Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        notes: ['"Zilla Slab"', 'Georgia', 'serif'],
        helvetica: ['Helvetica', 'Arial', 'sans-serif'],
        roboto: ['Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
