import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const code = '**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}';
const typescript = '**/*.{ts,mts,cts,tsx}';
const workspaces = ['apps/api', 'apps/web', 'scripts'];
const viteConfig = 'apps/web/vite.config.{js,mjs,cjs,ts,mts,cts}';

export default defineConfig([
  globalIgnores(['apps/*/dist/', 'apps/*/coverage/']),
  {
    files: ['eslint.config.mjs', ...workspaces.map((dir) => `${dir}/${code}`)],
    extends: [js.configs.recommended],
  },
  {
    files: workspaces.map((dir) => `${dir}/${typescript}`),
    extends: [tseslint.configs.recommended],
  },
  {
    files: ['eslint.config.mjs', `apps/api/${code}`, `scripts/${code}`, viteConfig],
    languageOptions: { globals: globals.nodeBuiltin },
  },
  {
    files: [`apps/web/${code}`],
    ignores: [viteConfig],
    languageOptions: { globals: globals.browser },
  },
  {
    files: workspaces.map((dir) => `${dir}/**/*.jsx`),
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  {
    files: ['apps/api/perf/**/*.k6.js'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        __ENV: 'readonly',
        open: 'readonly',
      },
    },
  },
]);
