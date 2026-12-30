import { VitePWA } from "vite-plugin-pwa";
export default {
  plugins: [
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "Pangkas Barbershop",
        short_name: "Pangkas",
        theme_color: "#faf9f6",
        background_color: "#faf9f6",
        icons: [192, 512].map((size) => ({
          src: "/icon" + size + ".png",
          sizes: size + "x" + size,
          type: "image/png",
        })),
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 4000000,
        globPatterns: ["**/*.{html,js,css,woff2,png,svg}"],
      },
    }),
  ],
};
