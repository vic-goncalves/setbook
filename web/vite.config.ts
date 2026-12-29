import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const commit = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.GITHUB_SHA

// Relative base so the same build works at https://<user>.github.io/setbook/ and locally.
// Routing is hash-based, so GitHub Pages never needs to resolve deep links.
export default defineConfig({
  base: './',
  plugins: [react()],
  // Recorded with layout recordings, to tell which version had the problem.
  define: { __BUILD__: JSON.stringify(commit?.slice(0, 7) ?? 'dev') },
  server: { port: 5173, fs: { allow: ['..'] } },
})
