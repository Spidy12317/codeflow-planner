import { useCallback, useEffect, useRef, useState } from 'react'
import { subscribe } from './events.js'

// A plan document (classes, execution): loaded from the API, live-updated over SSE, and
// saved (debounced) when the canvas changes it. An edit can come with a redo(doc) that applies
// it again to another version: when the agent writes while an edit is still waiting to be
// saved (the discovery, cards arriving one by one), the agent's version is taken and the
// waiting edits are replayed on it, so neither side overwrites the other.
export function useDoc(name, { saveDelay = 300 } = {}) {
  const [doc, setDoc] = useState(undefined)
  const [error, setError] = useState(null)
  const timer = useRef(null)
  const current = useRef(undefined)
  const redos = useRef([]) // edits made since the last save went out
  const show = useCallback((d) => {
    current.current = d
    setDoc(d)
  }, [])

  useEffect(() => {
    fetch(`/api/doc/${name}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
      .then((d) => (current.current === undefined || !redos.current.length ? show(d) : undefined))
      .catch((e) => setError(e.message))
    return subscribe(name, (remote) => {
      let d = remote
      for (const redo of redos.current) {
        try {
          d = redo(d)
        } catch {
          /* the item it edited is gone in the newer version */
        }
      }
      show(d)
    })
  }, [name, show])

  const save = useCallback(
    (next, redo) => {
      if (redo) redos.current.push(redo)
      show(next)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        const body = JSON.stringify(current.current)
        redos.current = []
        fetch(`/api/doc/${name}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }).catch((e) => setError(e.message))
      }, saveDelay)
    },
    [name, saveDelay, show],
  )

  return { doc, setDoc, save, error }
}
