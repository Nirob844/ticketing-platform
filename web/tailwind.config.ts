import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        stock: "#F4F7F6",
        hall: "#FFFFFF",
        hairline: "#D2DDD9",
        ink: "#10201C",
        "muted-ink": "#465853",
        boxwood: "#1E5B4C",
        "boxwood-dark": "#16463B",
        "stage-brass": "#A4660B",
        "punch-rose": "#A61B38",
        "sold-fill": "#DCE4E1",
      },
      fontFamily: {
        display: ["var(--font-bricolage)", "system-ui", "sans-serif"],
        sans: ["var(--font-ibm-plex)", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};

export default config;
