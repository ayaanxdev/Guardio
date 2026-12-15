/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        stonebg: "#F5F2EB",
        ivory: "#FFFDF9",
        warmborder: "#E4DDD0",
        ink: "#1C1917",
        calm: "#1B4D3E",
        alertRed: "#DC2626",
        alertAmber: "#D97706",
      },
      fontFamily: {
        sans: [
          "Plus Jakarta Sans",
          "Inter",
          "system-ui",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "sans-serif",
        ],
        display: [
          "Fraunces",
          "Georgia",
          "Cambria",
          "Times New Roman",
          "serif",
        ],
        mono: [
          "JetBrains Mono",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Monaco",
          "Consolas",
          "monospace",
        ],
      },
      boxShadow: {
        card: "0 1px 2px rgba(28, 25, 23, 0.04), 0 10px 28px -14px rgba(28, 25, 23, 0.09)",
        "card-hover":
          "0 2px 6px rgba(28, 25, 23, 0.05), 0 14px 32px -12px rgba(28, 25, 23, 0.13)",
      },
    },
  },
  plugins: [],
};
