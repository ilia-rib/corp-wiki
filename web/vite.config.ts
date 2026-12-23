import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { writeFileSync } from 'node:fs'

export default defineConfig({
  plugins: [react(), {
    name: 'keep-dist', // пустой файл нужен, чтобы go build работал и до сборки интерфейса
    closeBundle() { writeFileSync('dist/.gitkeep', '') },
  }],
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  server: { proxy: { '/api': 'http://127.0.0.1:8080' } },
})
