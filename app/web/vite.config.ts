import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { HOST, API_PORT, DEV_PORT } from '@sakkan/shared';

const target = `http://${HOST}:${API_PORT}`;
export default defineConfig({
  plugins: [react()],
  build: { target: 'es2022' },
  server: {
    host: HOST,
    port: DEV_PORT,
    strictPort: true,
    proxy:
      process.env.VITE_CANVAS_MOCK === '1'
        ? undefined
        : { '/api': { target, changeOrigin: true }, '/mcp': { target, changeOrigin: true } },
  },
});
