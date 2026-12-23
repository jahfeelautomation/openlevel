/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{js,jsx,ts,tsx}", "./components/**/*.{js,jsx,ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    // OpenLevel green and lime, the same as src/index.css.
    extend: { colors: { brand: '#3f6b53', lime: '#d5eca2' } },
  },
  plugins: [],
}
