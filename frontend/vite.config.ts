import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "agilefi-local-api",
      async configureServer(server) {
        // Load Node-only Mesh and Koios code outside the browser bundle.
        const modulePath = fileURLToPath(
          new URL("../off-chain/tools/frontend-api.mjs", import.meta.url),
        );
        const { createFrontendApi, frontendConfig } = await import(modulePath);
        server.middlewares.use(createFrontendApi(frontendConfig()));
      },
    },
  ],
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
});
