import { Fragment } from 'react'

// The little markdown Claude writes in messages: paragraphs, "-"/"*"/"1." lists, **bold**,
// *italic* and `code`. Rendered as React elements (never as HTML), so text stays inert.

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g

function inline(text) {
  return text.split(INLINE).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <b key={i}>{part.slice(2, -2)}</b>
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <i key={i}>{part.slice(1, -1)}</i>
    return <Fragment key={i}>{part}</Fragment>
  })
}

const ITEM = /^\s*(?:[-*]|\d+[.)])\s+/

export function Markdown({ text = '' }) {
  const blocks = []
  for (const line of text.split('\n')) {
    const item = ITEM.test(line)
    const last = blocks.at(-1)
    if (!line.trim()) blocks.push(null)
    else if (item) {
      const ordered = /^\s*\d/.test(line)
      if (last?.list && last.ordered === ordered) last.lines.push(line.replace(ITEM, ''))
      else blocks.push({ list: true, ordered, lines: [line.replace(ITEM, '')] })
    } else if (last && !last.list) last.lines.push(line)
    else blocks.push({ list: false, lines: [line] })
  }
  return (
    <div className="md">
      {blocks.filter(Boolean).map((b, i) => {
        if (!b.list) return <p key={i}>{inline(b.lines.join(' '))}</p>
        const List = b.ordered ? 'ol' : 'ul'
        return (
          <List key={i}>
            {b.lines.map((l, j) => (
              <li key={j}>{inline(l)}</li>
            ))}
          </List>
        )
      })}
    </div>
  )
}
