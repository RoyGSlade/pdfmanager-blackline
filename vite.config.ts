import { sites } from '@openai/sites-vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';
import { pdfjsAssets } from './scripts/pdfjs-assets.ts';

export default defineConfig(() => {
  return {
    base: process.env.BASE_PATH || '/',
    plugins: [sites(), react(), tailwindcss(), pdfjsAssets(import.meta.dirname)],
    // The engine reads three optional switches from process.env (outline heading model); a browser has no `process`, so they are fixed as unset.
    define: {
      'process.env.PDFMANAGER_BODY_MODEL': 'undefined',
      'process.env.PDFMANAGER_BODY_SKIP': 'undefined',
      'process.env.PDFMANAGER_BODY_DEBUG': 'undefined',
    },
    resolve: {
      alias: {
        '@': import.meta.dirname,
      },
    },
    server: {
      strictPort: true,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: {
      port: 4173,
      strictPort: true,
    },
    build: {
      rollupOptions: {
        output: {
          assetFileNames(asset) {
            if (asset.names.includes('eng.traineddata.gz')) return 'assets/ocr-[hash]/[name][extname]';
            return 'assets/[name]-[hash][extname]';
          },
          manualChunks(moduleId) {
            if (!moduleId.includes('node_modules')) return;
            if (moduleId.includes('pdf-lib') || moduleId.includes('pdfjs-dist')) return 'pdf-vendor';
            if (moduleId.includes('react')) return 'react-vendor';
            if (moduleId.includes('lucide-react')) return 'ui-vendor';
          },
        },
      },
    },
  };
});
