import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Injecte un identifiant de build dans le HTML.
 * Permet de vérifier quelle version est réellement servie :
 *   curl -s https://compound.olm.re/ | grep build-id
 */
function buildStamp() {
  const id = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  return {
    name: "build-stamp",
    transformIndexHtml(html) {
      return html.replace(
        "</head>",
        `  <meta name="build-id" content="${id}" />\n  </head>`
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), buildStamp()],
  preview: {
    allowedHosts: true,
  },
});
