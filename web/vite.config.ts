import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// GitHub Pages 的專案網站位於 /ndhu-food-ai/（build 與 preview 都使用）；本機開發（dev）使用 /。路由採 HashRouter，不需要伺服器改寫。
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/ndhu-food-ai/' : '/',   // preview 要和正式部署使用同一個路徑
  plugins: [react()],
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  test: { environment: 'node' },
}))
