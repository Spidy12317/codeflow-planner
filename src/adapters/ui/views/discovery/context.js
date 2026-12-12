import { createContext, useContext } from 'react'

// Shared by the Discovery board's notes.
// Actions: the edits notes make ({ setGoal, answer, decide, setReq, add, remove, nfr, confirm,
//   setItem, approve, reopen, askScreens, ask, seen }).
// Doc: { discovery, ready }: the normalized discovery and its readiness, for notes that read
//   more than their own data.
// Highlight: ids linked to whatever is hovered ({ ids: Set, hover(id | null) }).
// Followups: the latest thread on each item (question follow-ups, corrections), by item id.
export const Actions = createContext(null)
export const useActions = () => useContext(Actions)
export const Doc = createContext(null)
export const useDiscovery = () => useContext(Doc)
export const Highlight = createContext({ ids: new Set(), hover: () => {} })
export const useHighlight = () => useContext(Highlight)
export const Followups = createContext({})
export const useFollowups = () => useContext(Followups)

// Inputs inside notes must not pan, drag or zoom the board.
export const FIELD = 'nodrag nopan nowheel'
