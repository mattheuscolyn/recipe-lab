import { expect, it, vi } from 'vitest'
import { lookup } from './handler'

const env = {enabled:true,url:'https://example.test',key:'test-public-key',contact:'https://example.test/project'}
const request = (barcode='3274080005003') => new Request('https://edge.test',{method:'POST',body:JSON.stringify({barcode}),
  headers:{origin:'https://mattheuscolyn.github.io',authorization:'Bearer synthetic-token'}})
it('sends the barcode and field selector upstream only after a successful reservation', async()=>{
  const send = vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json({product:{product_name:'Fixture'}}))
  expect(await (await lookup(request(),env,send)).json()).toEqual({name:'Fixture'})
  const [url,options] = send.mock.calls[1]
  expect(url.href).toBe('https://world.openfoodfacts.org/api/v3.6/product/3274080005003.json?fields=product_name%2Cbrands%2Cquantity%2Cserving_size%2Cserving_quantity%2Cserving_quantity_unit%2Cpackagings')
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

it.each([
  ['0041192103810', 'Raisin Bran', "Kellogg's", '20.9 oz', "Kellogg's Raisin Bran", {amount:20.9,unit:'oz_mass'}],
  ['0021130008155', 'Tomato Ketchup', 'Signature Kitchens', '17 g', 'Signature Kitchens Tomato Ketchup', undefined],
  ['3274080005003', 'Example Juice', 'Example', '12 fl oz', 'Example Juice', {amount:12,unit:'fl_oz'}],
  ['3274080005003', 'Juice', 'First, Second', '2 x 12 oz', 'Juice', undefined],
  ['3274080005003', 'Juice', '', '12 oz (355 ml)', 'Juice', undefined],
  ['3274080005003', 'Juice', '', null, 'Juice', undefined],
])('returns editable label information for %s, %s, %s, %s', async (code, product_name, brands, quantity, name, packageSize) => {
  const send = vi.fn().mockResolvedValueOnce(Response.json(true))
    .mockResolvedValueOnce(Response.json({product:{product_name, brands, quantity, ...(code === '0021130008155' ? {serving_size:'1 portion (17 g)',serving_quantity:'17',serving_quantity_unit:'g',packagings:[]} : {serving_size:'1 cup'})}}))
  expect(await (await lookup(request(String(code)),env,send)).json()).toEqual({name,...(packageSize ? {packageSize} : {})})
})

it.each([
  [{number_of_units:1,quantity_per_unit:'5 g'}, {amount:5,unit:'g'}],
  [{number_of_units:1,quantity_per_unit:'50 g'}, undefined],
  [{number_of_units:2,quantity_per_unit:'5 g'}, undefined],
  [null, undefined],
])('requires corroboration when a label equals one serving', async (part, expected) => {
  const item = {product_name:'Mini pack', quantity:'5 g', serving_size:'1 serving (0.005 kg)', packagings:part ? [part] : []}
  const send = vi.fn().mockResolvedValueOnce(Response.json(true)).mockResolvedValueOnce(Response.json({product:item}))
  expect((await (await lookup(request(),env,send)).json()).packageSize).toEqual(expected)
})
