import {fireEvent,render,screen,waitFor} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import App from '../App'
import {PantryOfferLinks} from './PantryOfferLinks'

const rpc=vi.hoisted(()=>vi.fn())
vi.mock('../cloud/supabase',()=>({getAccountClient:()=>({rpc})}))
it('reviews private offers from a repeat scan and explicitly links and unlinks without saving the lot',async()=>{
  localStorage.clear()
  vi.stubEnv('VITE_OPEN_FOOD_FACTS_LOOKUP','false')
  const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))
  const enter=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}})
  const scan=()=>{click('Scan barcode');enter('Barcode','0041192103810');click('Look up barcode')}
  render(<App/>)
  click('Pantry'); scan()
  enter('Product name','Cereal')
  enter('Search pantry ingredients','Garlic')
  fireEvent.click(screen.getAllByRole('button',{name:/^Garlic /i})[0])
  enter('Pantry quantity','1');click('Add to pantry')
  rpc.mockImplementation(async (_name,args)=>({data:[{id:'price-a',identity:{...args.expected_product,product:'Cereal box',retailer:'Store A'},
    dollars:3,linked:args.action==='link'}]}))
  scan()
  expect(screen.queryByRole('button',{name:'Review price links'})).toBeNull()
  enter('Labeled package amount','20.9');enter('Package unit','oz_mass')
  click('Save labeled size only')
  await screen.findByText(/^Labeled size updated/)
  expect(screen.getByLabelText('Pantry quantity')).toHaveValue(null)
  click('Close pantry item editor')
  expect(screen.getAllByRole('heading',{name:'Cereal'})).toHaveLength(1)
  scan()
  await waitFor(()=>expect(screen.getByRole('button',{name:'Review price links'})).toBeEnabled())
  expect(screen.queryByText('Store A')).toBeNull()
  click('Review price links');click('Link exact package')
  await screen.findByRole('button',{name:'Unlink'})
  click('Hide price options');expect(screen.getByText('Store A')).toBeVisible()
  click('Review price links');click('Unlink')
  await screen.findByRole('button',{name:'Link exact package'})
  expect(rpc.mock.calls.map(([,args])=>args.action)).toEqual([undefined,undefined,'link','unlink'])
  vi.unstubAllEnvs()
})

it('requires a separate confirmation and sends the reviewed revision only on replacement',async()=>{
  rpc.mockReset()
  const product={name:'Box',ingredientId:'cereal',variantId:'dry',source:'manual' as const,packageSize:{amount:20.9,unit:'oz_mass' as const}}
  const identity={ingredientId:'cereal',variantId:'dry',packageSize:product.packageSize,retailer:'Store B',product:'Current offer'}
  const previousRevision='d15ee690-fe17-4c0f-b227-6fa1a4eca7fa'
  rpc.mockImplementation(async (_name,args)=>({data:[{id:'price-b',identity,dollars:4,linked:args.action==='replace',previousRevision:args.action?null:previousRevision}]}))
  render(<PantryOfferLinks barcode="0041192103810" product={product}/>)
  const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))
  await waitFor(()=>expect(screen.getByRole('button',{name:'Review price links'})).toBeEnabled())
  click('Review price links');click('Replace previous link…');click('Keep previous link')
  expect(rpc).toHaveBeenCalledTimes(1)
  click('Replace previous link…');click('Confirm replacement')
  await screen.findByRole('button',{name:'Unlink'})
  expect(rpc.mock.calls[1][1]).toMatchObject({action:'replace',expected_offer:{...identity,previousRevision}})
})
