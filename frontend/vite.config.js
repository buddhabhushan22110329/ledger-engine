import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// /api requests ko backend (8081) pe forward karta hai, isliye CORS ka error nahi aata.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:8081', changeOrigin: true } } }
})
