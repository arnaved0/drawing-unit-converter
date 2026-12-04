import { defineConfig, configDefaults } from 'vitest/config';

// The drawing evaluation (eval/) runs on its own: npm run eval
export default defineConfig({ test: { exclude: [...configDefaults.exclude, 'eval/**'] } });
