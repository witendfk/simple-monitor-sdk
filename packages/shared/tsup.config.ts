import { defineConfig } from 'tsup'
import pkg from './package.json'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
  },
  // SDK 版本构建期注入（H-05）：constants.ts 里的 __SDK_VERSION__ 被替换成本包 version 的字面量，
  // 信封上报的 auth.sdk.version 不再靠手工同步
  define: {
    __SDK_VERSION__: JSON.stringify(pkg.version),
  },
  format: ['esm', 'cjs'],
  dts: false,
  clean: true,
  sourcemap: true,
  target: 'es2020',
  splitting: false,
  noExternal: ['@simple-monitor/types'],
  tsconfig: './tsconfig.json',
})
