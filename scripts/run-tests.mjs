import { readdirSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { build } from 'esbuild'

const root = resolve(process.cwd())
const testsDir = join(root, 'tests')
const outDir = join(root, '.test-dist')

function collectTests(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectTests(full))
    } else if (entry.name.endsWith('.test.ts')) {
      files.push(full)
    }
  }
  return files
}

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const entryPoints = collectTests(testsDir)
if (entryPoints.length === 0) {
  console.error('No test files found in tests/')
  process.exit(1)
}

await build({
  entryPoints,
  outdir: outDir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  alias: { '@': join(root, 'src') },
  outExtension: { '.js': '.mjs' },
  packages: 'external',
})

const builtFiles = []
function collectBuilt(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectBuilt(full)
    else if (entry.name.endsWith('.mjs')) builtFiles.push(full)
  }
}
collectBuilt(outDir)

const result = spawnSync(process.execPath, ['--test', ...builtFiles], {
  stdio: 'inherit',
})

rmSync(outDir, { recursive: true, force: true })
process.exit(result.status ?? 1)
