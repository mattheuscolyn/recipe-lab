import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { getAccountClient } from '../cloud/supabase'
import { productSchema, type PantryProduct } from '../domain/barcode'
import { unitLabel } from '../domain/unitLabel'

const identity = productSchema.pick({ingredientId:true,variantId:true}).extend({
  packageSize: productSchema.shape.packageSize.unwrap().unwrap(),
  product:z.string(), retailer:z.string(),
})
const offersSchema = z.array(z.object({id:z.string(),identity,dollars:z.number(),linked:z.boolean(),previousRevision:z.uuid().nullish()}))
type Offer = z.infer<typeof offersSchema>[number]

export function PantryOfferLinks({barcode, product}: {barcode:string; product:PantryProduct}) {
  const [offers,setOffers] = useState<Offer[]>([])
  const [confirm,setConfirm] = useState<Offer | null>(null)
  const [review,setReview] = useState(false)
  const [busy,setBusy] = useState(true)
  const [error,setError] = useState('')
  const live = useRef(0)
  const expected = JSON.stringify({ingredientId:product.ingredientId,variantId:product.variantId,packageSize:product.packageSize})
  useEffect(() => {
    async function read() {
      const generation = ++live.current
      try {
        const {data,error} = await getAccountClient().rpc('recipe_lab_pantry_offers',{barcode,expected_product:JSON.parse(expected)})
        if (error) throw error
        if (live.current === generation) { setOffers(offersSchema.parse(data)); setError('') }
      } catch { if (live.current === generation) { setOffers([]); setError('Saved prices are unavailable.') } }
      finally { if (live.current === generation) setBusy(false) }
    }
    void read()
    function refresh() { setConfirm(null); setOffers([]); setBusy(true); void read() }
    window.addEventListener('focus',refresh)
    return () => { live.current = -1; window.removeEventListener('focus',refresh) }
  },[barcode,expected])
  async function change(offer:Offer, replace=false) {
    const generation = live.current
    setConfirm(null); setBusy(true); setError('')
    try {
      const {data,error} = await getAccountClient().rpc('recipe_lab_pantry_offers',{
        barcode,expected_product:JSON.parse(expected),action:replace?'replace':offer.linked?'unlink':'link',
        selected_id:offer.id,expected_offer:replace ? {...offer.identity,previousRevision:offer.previousRevision} : offer.identity,
      })
      if (error) throw error
      if (live.current === generation) setOffers(offersSchema.parse(data))
    } catch {
      if (live.current === generation) { setOffers([]); setError('Prices or access changed. Reopen the item to refresh.') }
    } finally { if (live.current === generation) setBusy(false) }
  }
  return <fieldset><legend>My saved prices</legend>
    <button type="button" aria-expanded={review} disabled={busy} onClick={()=>{setConfirm(null);setReview(!review)}}>{review?'Hide price options':'Review price links'}</button>
    {review && <p>Link only offers for this exact labeled package. Each link is private to your account.</p>}
    {error && <p role="status">{error}</p>}
    {review && !busy && !error && !offers.length && <p>No eligible saved offers for this package.</p>}
    {offers.filter(o=>review || o.linked).map(o=><div key={o.id}>
      <strong>{o.identity.retailer}</strong> · {o.identity.product} · {o.identity.packageSize.amount} {unitLabel(o.identity.packageSize.unit)} · ${o.dollars.toFixed(2)}
      {review && (confirm === o ? <>
        <p>Remove your previous package link for this offer and link it to barcode {barcode}?</p>
        <button type="button" disabled={busy} onClick={()=>void change(o,true)}>Confirm replacement</button>
        <button type="button" onClick={()=>setConfirm(null)}>Keep previous link</button>
      </> : <button type="button" disabled={busy} onClick={()=>o.previousRevision ? setConfirm(o) : void change(o)}>
        {o.previousRevision?'Replace previous link…':o.linked?'Unlink':'Link exact package'}
      </button>)}
    </div>)}
  </fieldset>
}
