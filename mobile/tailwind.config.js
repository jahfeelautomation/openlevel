/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{js,jsx,ts,tsx}", "./components/**/*.{js,jsx,ts,tsx}", "./lib/**/*.{ts,tsx}"],
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      // The website's colours, the same as src/index.css.
      colors: require("./lib/colors.json"),
      fontFamily: { sans: ["Lato"] },
    },
  },
  plugins: [],
}
