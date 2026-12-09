import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { engineDev } from './vite/engineDev.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), engineDev()],
  server: {
    // Tauri expects 1420; PORT lets an external preview tool pick another port.
    port: Number(process.env.PORT) || 1420,
    strictPort: true,
  },
})
