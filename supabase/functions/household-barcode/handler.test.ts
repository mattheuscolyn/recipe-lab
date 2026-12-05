import { expect, it, vi } from 'vitest'
import { lookup } from './handler'

const env = {enabled:true,url:'https://example.test',key:'test-public-key',contact:'https://example.test/project'}
const request = (barcode='3274080005003') => new Request('https://edge.test',{method:'POST',body:JSON.stringify({barcode}),
  headers:{origin:'https://mattheuscolyn.github.io',authorization:'Bearer synthetic-token'}})
it('sends the barcode and field selector upstream only after a successful reservation', async()=>{
  const send = vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json({product:{product_name:'Fixture'}}))
  expect(await (await lookup(request(),env,send)).json()).toEqual({name:'Fixture'})
  const [url,options] = send.mock.calls[1]
  expect(url.href).toBe('https://world.openfoodfacts.org/api/v3.6/product/3274080005003.json?fields=product_name')
  expect(options.headers).toEqual({'User-Agent':'RecipeLab/0.3 (https://example.test/project)'})
  expect(options.credentials).toBe('omit');expect(options.redirect).toBe('error')
})
it('rejects disabled, malformed, denied and throttled calls before product lookup', async()=>{
  const send = vi.fn()
  expect((await lookup(request(),{...env,enabled:false},send)).status).toBe(503)
  expect((await lookup(request('3274080005004'),env,send)).status).toBe(400)
  expect(send).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(new Response(null,{status:403})).mockResolvedValueOnce(Response.json(false))
  expect((await lookup(request(),env,send)).status).toBe(403)
  expect((await lookup(request(),env,send)).status).toBe(429)
  expect(send).toHaveBeenCalledTimes(2)
})
it('bounds provider responses and propagates a rate-limit response',async()=>{
  for(const [upstream,status] of [[new Response('x'.repeat(17000)),503],[new Response(null,{status:429}),429]] as const){
    const send=vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(upstream)
    expect((await lookup(request(),env,send)).status).toBe(status)
  }
})
