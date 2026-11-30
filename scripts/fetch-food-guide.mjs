import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const run = promisify(execFile)
const root = 'https://www.canada.ca'
const indexPath = '/en/health-canada/services/food-guide/eating-support/kitchen/recipes.html'
const cache = process.argv[2]
if (!cache) throw new Error('Usage: node scripts/fetch-food-guide.mjs <cache-dir>')
await mkdir(cache, { recursive: true })

async function fetchPage(path, filename) {
  const file = join(cache, filename)
  try { return await readFile(file, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error }
  const { stdout } = await run('curl', ['--fail', '--silent', '--show-error', '--max-time', '30', '--retry', '2', '--retry-max-time', '45', root + path], { maxBuffer: 2_000_000 })
  await writeFile(file, stdout, { flag: 'wx' })
  return stdout
}

const html = await fetchPage(indexPath, 'index.html')
const links = [...html.matchAll(/data-wb-tags="([^"]*meal__[^"]*)"[^>]*>[\s\S]*?<a class="text-white stretched-link" href="([^"]+)"/g)]
const records = links.flatMap(([, tags, path]) => {
  const slug = path.match(/\/recipes\/([\w/-]+)\.html$/)?.[1]
  if (!slug || !path.startsWith(indexPath.replace('.html', '/'))) return []
  return [{ tags: tags.split(' '), path, slug }]
})
if (records.length < 50) throw new Error('Recipe index layout changed or its response was incomplete')
await writeFile(join(cache, 'index.json'), JSON.stringify(records))
let index = 0
await Promise.all(Array.from({ length: 3 }, async () => {
  while (index < records.length) {
    const record = records[index++]
    await fetchPage(record.path, record.slug.replaceAll('/', '--') + '.html')
    await new Promise((resolve) => setTimeout(resolve, 220))
  }
}))
console.log(`Cached ${records.length} first-party recipe pages under ${cache}`)
