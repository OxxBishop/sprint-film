import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    // The retro panel imports the Forge side's pure story builder (../../src/story.js); the build needs nothing.
    fs: { allow: ['.', '../../src'] }
  },
  build: {
    outDir: 'build'
  },
  base: './'
});
