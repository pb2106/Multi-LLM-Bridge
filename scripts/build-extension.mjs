import { build } from 'vite';
import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const distDir = resolve(root, 'dist');

async function buildExtension() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  // 1. Build Side Panel (HTML + TS + CSS)
  await build({
    configFile: false,
    root: resolve(root, 'src/sidepanel'),
    base: './',
    build: {
      outDir: distDir,
      emptyOutDir: false,
      rollupOptions: {
        input: resolve(root, 'src/sidepanel/sidepanel.html'),
      },
    },
  });

  // 2. Build Background Service Worker (ES module)
  await build({
    configFile: false,
    build: {
      outDir: distDir,
      emptyOutDir: false,
      lib: {
        entry: resolve(root, 'src/background/index.ts'),
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Build Content Scripts (self-contained IIFE bundles)
  const contentEntries = [
    { name: 'content-claude', entry: resolve(root, 'src/content/claude.ts') },
    { name: 'content-chatgpt', entry: resolve(root, 'src/content/chatgpt.ts') },
    { name: 'content-gemini', entry: resolve(root, 'src/content/gemini.ts') },
    { name: 'content-grok', entry: resolve(root, 'src/content/grok.ts') },
  ];

  for (const item of contentEntries) {
    await build({
      configFile: false,
      build: {
        outDir: distDir,
        emptyOutDir: false,
        lib: {
          entry: item.entry,
          name: item.name.replace(/-/g, '_'),
          formats: ['iife'],
          fileName: () => `${item.name}.js`,
        },
        rollupOptions: {
          output: {
            inlineDynamicImports: true,
          },
        },
      },
    });
  }

  // 4. Copy manifest.json and icons
  copyFileSync(resolve(root, 'manifest.json'), resolve(distDir, 'manifest.json'));
  cpSync(resolve(root, 'public/icons'), resolve(distDir, 'icons'), {
    recursive: true,
  });

  console.log('Extension built successfully into dist/');
}

buildExtension().catch((err) => {
  console.error('Extension build failed:', err);
  process.exit(1);
});
