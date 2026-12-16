import { defineConfig } from 'tsup'

export default defineConfig({
  // precollect（L-05）：零依赖的 loader 入口，要能在 SDK 主体之前单独加载，所以单列一个 entry
  entry: ['src/index.ts', 'src/precollect.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'es2020',
  splitting: false,
})
