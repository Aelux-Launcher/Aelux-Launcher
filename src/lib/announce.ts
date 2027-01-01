/**
 * 公告正文的轻量排版。
 *
 * 约定：公告只有两种东西——小标题和条目。正文写成
 *
 *   ## 小标题
 *   - 一条改动
 *   - 另一条改动
 *
 * 这里把它拆成块交给模板渲染成 `<h>` / `<ul><li>`，不再整段塞进一个 `<p>`
 * （整段纯文本会把 `- ` 原样打出来，看着像小说）。老公告里那种成段文字也照旧
 * 当段落显示，不用重写历史。
 */

export type AnnounceBlock =
  | { type: 'head'; text: string }
  | { type: 'text'; text: string }
  | { type: 'list'; items: string[] }

/** 行首的列表标记：Markdown 的 `-` / `*`，以及中文习惯的 `·`。 */
const ITEM_RE = /^\s*(?:[-*·])\s+(.*)$/

export function parseAnnounceBody(body: string): AnnounceBlock[] {
  const blocks: AnnounceBlock[] = []
  let items: string[] = []

  const flush = () => {
    if (items.length) {
      blocks.push({ type: 'list', items })
      items = []
    }
  }

  for (const raw of body.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim()
    if (!line) {
      flush()
      continue
    }
    const item = ITEM_RE.exec(line)
    if (item) {
      items.push(item[1].trim())
      continue
    }
    flush()
    const head = /^#{1,6}\s+(.*)$/.exec(line)
    if (head) {
      blocks.push({ type: 'head', text: head[1].trim() })
      continue
    }
    // 连续的非列表行并成一段，避免一句一行被拆散
    const last = blocks[blocks.length - 1]
    if (last && last.type === 'text') last.text = `${last.text} ${line}`
    else blocks.push({ type: 'text', text: line })
  }
  flush()
  return blocks
}
