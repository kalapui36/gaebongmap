import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// base './' 로 두면 빌드 결과를 어느 경로에 올려도 모델·스크립트를 상대 경로로 찾는다.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
})
