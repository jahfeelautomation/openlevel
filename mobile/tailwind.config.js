/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{js,jsx,ts,tsx}", "./components/**/*.{js,jsx,ts,tsx}", "./lib/**/*.{ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    // OpenLevel green and lime, the same as src/index.css.
    extend: {
      colors: {
        brand: '#3f6b53',
        lime: '#d5eca2',
        // The website's greens in place of plain greys.
        zinc: {
          50: '#f6f8f4', 100: '#edf1ea', 200: '#dde4da', 300: '#c6d0c3', 400: '#94a399',
          500: '#8a9a90', 600: '#4d5d54', 700: '#374840', 800: '#253830', 900: '#1a2f26', 950: '#10221a',
        },
      },
    },
  },
  plugins: [],
}
