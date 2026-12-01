import { useState } from 'react'
import { appStorage } from '../cloud/storage'
import { exportHousehold } from '../domain/householdTransfer'

export function HouseholdTransfer() {
  const [message, setMessage] = useState('')
  return <button type="button" onClick={() => {
    try {
      const contents = exportHousehold(appStorage(), new Date().toISOString())
      const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'recipe-lab-account.json'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch { setMessage('Account data could not be downloaded.') }
  }}>Download account data{message ? <span role="status"> · {message}</span> : null}</button>
}
