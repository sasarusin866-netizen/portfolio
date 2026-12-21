import { defineConfig } from 'vite';

export default defineConfig({
  // Относительные пути нужны, чтобы dist открывался из подпапки или архива.
  base: './',
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: {
    target: 'es2020',
    outDir: 'dist',
    sourcemap: false,
  },
});
