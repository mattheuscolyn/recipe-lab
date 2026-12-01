import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  base: '/recipe-lab/',
  plugins: [react(), {
    name: 'exclude-recipe-fixtures',
    apply: 'build',
    generateBundle(_, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue
        const fixture = Object.keys(output.modules).find((id) => /\/(?:bulkRecipeBatch\.json|pilotCatalog\.ts|expandedCatalog\.ts|reviewedRecipeCatalogV3\.ts|g3aWeekFixtures\.ts|generatorV3Fixtures\.ts)$/.test(id))
        if (fixture) this.error(`Recipe fixtures cannot ship in the production application: ${fixture}`)
      }
    },
  }],
  test: { environment: 'jsdom', setupFiles: './src/test/setup.ts', css: true },
})
