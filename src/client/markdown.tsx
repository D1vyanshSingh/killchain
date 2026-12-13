import { Fragment, type ReactNode } from 'react'

/** Only same-origin uploads and https images are ever rendered. */
function imageSource(url: string): string | null {
  if (url.startsWith('/api/attachments/')) return url
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

function inline(text: string, key: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(!\[[^\]]*\]\([^)\s]+\)|`[^`]+`|\*\*[^*]+\*\*)/g
  let last = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const token = match[0]
    if (token.startsWith('![')) {
      const parts = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(token)
      const src = parts ? imageSource(parts[2]!) : null
      if (parts && src)
        nodes.push(
          <img
            key={`${key}-i${index++}`}
            src={src}
            alt={parts[1]}
            loading="lazy"
          />,
        )
      else nodes.push(token)
    } else if (token.startsWith('`'))
      nodes.push(<code key={`${key}-c${index++}`}>{token.slice(1, -1)}</code>)
    else
      nodes.push(
        <strong key={`${key}-b${index++}`}>{token.slice(2, -2)}</strong>,
      )
    last = match.index + token.length
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

/** A deliberately small Markdown renderer: headings, lists, code, bold, inline code. */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  const lines = text.split('\n')
  let key = 0
  let index = 0
  let paragraph: string[] = []
  let list: { ordered: boolean; items: string[] } | null = null

  const flushParagraph = () => {
    if (!paragraph.length) return
    // A typed line break stays a line break, the way the note was written.
    const content = paragraph.map((row, position) => (
      <Fragment key={position}>
        {inline(row, `p${key}-${position}`)}
        {position < paragraph.length - 1 ? <br /> : null}
      </Fragment>
    ))
    blocks.push(<p key={key++}>{content}</p>)
    paragraph = []
  }
  const flushList = () => {
    if (!list) return
    const current = list
    const items = current.items.map((item, position) => (
      <li key={position}>{inline(item, `l${key}-${position}`)}</li>
    ))
    blocks.push(
      current.ordered ? <ol key={key++}>{items}</ol> : <ul key={key++}>{items}</ul>,
    )
    list = null
  }

  while (index < lines.length) {
    const line = lines[index]!.replace(/[ \t]+$/, '')
    if (line.startsWith('```')) {
      flushParagraph()
      flushList()
      const body: string[] = []
      index++
      while (index < lines.length && !lines[index]!.trimStart().startsWith('```')) {
        body.push(lines[index]!)
        index++
      }
      index++
      blocks.push(
        <pre key={key++}>
          <code>{body.join('\n')}</code>
        </pre>,
      )
      continue
    }
    // A space after the hashes is conventional, but `#Heading` is allowed too.
    const heading = /^(#{1,4})[ \t]*(.+)$/.exec(line)
    if (heading) {
      flushParagraph()
      flushList()
      const content = inline(heading[2]!, `h${key}`)
      blocks.push(
        heading[1]!.length <= 2 ? (
          <h2 key={key++}>{content}</h2>
        ) : (
          <h3 key={key++}>{content}</h3>
        ),
      )
      index++
      continue
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || numbered) {
      flushParagraph()
      const ordered = Boolean(numbered)
      if (!list || list.ordered !== ordered) {
        flushList()
        list = { ordered, items: [] }
      }
      list.items.push((bullet?.[1] ?? numbered![1])!)
      index++
      continue
    }
    if (!line.trim()) {
      flushParagraph()
      flushList()
      index++
      continue
    }
    flushList()
    paragraph.push(line)
    index++
  }
  flushParagraph()
  flushList()

  if (!blocks.length)
    return <p className="preview-empty">Nothing written yet.</p>
  return <div className="preview-body">{blocks}</div>
}
