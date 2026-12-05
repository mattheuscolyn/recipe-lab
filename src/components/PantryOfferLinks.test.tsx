import {fireEvent,render,screen,waitFor} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import App from '../App'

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
  enter('Product name','Cereal');enter('Labeled package amount','20.9');enter('Package unit','oz_mass')
  enter('Search pantry ingredients','Garlic')
  fireEvent.click(screen.getAllByRole('button',{name:/^Garlic /i})[0])
  enter('Pantry quantity','1');click('Add to pantry')
  rpc.mockImplementation(async (_name,args)=>({data:[{id:'price-a',identity:{...args.expected_product,product:'Cereal box',retailer:'Store A'},
    dollars:3,linked:args.action==='link'}]}))
  scan()
  await waitFor(()=>expect(screen.getByRole('button',{name:'Review price links'})).toBeEnabled())
  expect(screen.queryByText('Store A')).toBeNull()
  click('Review price links');click('Link exact package')
  await screen.findByRole('button',{name:'Unlink'})
  click('Hide price options');expect(screen.getByText('Store A')).toBeVisible()
  click('Review price links');click('Unlink')
  await screen.findByRole('button',{name:'Link exact package'})
  expect(rpc.mock.calls.map(([,args])=>args.action)).toEqual([undefined,'link','unlink'])
  vi.unstubAllEnvs()
})
