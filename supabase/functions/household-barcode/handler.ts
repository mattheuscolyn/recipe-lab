const allowedOrigin = 'https://mattheuscolyn.github.io'
const cors = {
  'Access-Control-Allow-Origin': allowedOrigin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Cache-Control': 'no-store', Vary: 'Origin',
}

async function boundedText(body: ReadableStream<Uint8Array> | null, max: number) {
  if (!body) throw new Error('Missing response')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = '', size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      size += value.length
      if (size > max) throw new Error('Body too large')
      text += decoder.decode(value, {stream:true})
    }
  } finally { await reader.cancel() }
}

const labelUnits = new Map([
  ['g', 'g'], ['kg', 'kg'], ['oz', 'oz_mass'], ['lb', 'lb'],
  ['ml', 'ml'], ['l', 'l'], ['fl oz', 'fl_oz'],
])

function packageFromLabel(label: unknown) {
  if (typeof label !== 'string') return
  const parts = /^(\d+(?:\.\d+)?)\s*(g|kg|oz|lb|ml|l|fl oz)$/i.exec(label.trim())
  if (!parts) return
  const amount = Number(parts[1])
  const unit = labelUnits.get(parts[2].toLowerCase())
  if (unit && Number.isFinite(amount) && amount > 0) return { amount, unit }
}

export async function lookup(request: Request, env: {enabled: boolean; url: string; key: string; contact: string}, send = fetch) {
  const reply = (status: number, suggestion?: {name: string; packageSize?: ReturnType<typeof packageFromLabel>}) => new Response(suggestion ? JSON.stringify(suggestion) : null,
    {status, headers: {...cors, 'Content-Type':'application/json'}})
  if (request.headers.get('origin') !== allowedOrigin) return reply(403)
  if (request.method === 'OPTIONS') return reply(204)
  if (request.method !== 'POST') return reply(405)
  if (!env.enabled || !env.contact) return reply(503)
  const token = request.headers.get('authorization')
  if (!token || !/^Bearer [^\s]+$/i.test(token)) return reply(401)
  let code: string
  try {
    const data = JSON.parse(await boundedText(request.body,128))
    if (Object.keys(data).length !== 1 || typeof data.barcode !== 'string') return reply(400)
    code = data.barcode
    if (!/^(?:\d{8}|\d{12,14})$/.test(code) || [...code].reverse().reduce((sum,d,i)=>sum+Number(d)*(i%2?3:1),0)%10) return reply(400)
  } catch {return reply(400)}
  try {
    const slot = await send(new URL('/rest/v1/rpc/recipe_lab_reserve_lookup',env.url), {
      method:'POST',headers:{authorization:token,apikey:env.key,'Content-Type':'application/json'},body:'{}',
      redirect:'error',signal:AbortSignal.timeout(3000),
    })
    if (!slot.ok) return reply(slot.status===401 || slot.status===403 ? 403 : 503)
    const reserved = JSON.parse(await boundedText(slot.body,32))
    if (reserved !== true) return reply(reserved===false ? 429 : 503)
    const endpoint = new URL('https://world.openfoodfacts.org/api/v3.6/product/'+code+'.json')
    endpoint.searchParams.set('fields','product_name,brands,quantity')
    const product = await send(endpoint,{headers:{'User-Agent':'RecipeLab/0.3 ('+env.contact+')'},credentials:'omit',
      referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(6000)})
    if (!product.ok) return reply(product.status===404 || product.status===429 ? product.status : 503)
    const item = JSON.parse(await boundedText(product.body,16384))?.product
    const name = typeof item?.product_name === 'string' && item.product_name.trim()
    if (!name) return reply(404)
    const brand = typeof item.brands === 'string' && item.brands.trim()
    const distinctBrand = brand && brand.length <= 80 && !/[,;|]/.test(brand) &&
      !name.toLowerCase().includes(brand.toLowerCase())
    return reply(200, {name: (distinctBrand ? brand + ' ' + name : name).slice(0,200),
      packageSize: packageFromLabel(item.quantity)})
  } catch { return reply(503) }
}
