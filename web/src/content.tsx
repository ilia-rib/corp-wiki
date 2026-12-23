import { useEffect, useRef } from 'react'
import { go } from './state'

let seq = 0
/** HTML статьи. Он уже очищен сервером; здесь оживают схемы Mermaid и внутренние ссылки. */
export function Content({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = ref.current!
    box.innerHTML = html
    let live = true
    const blocks = [...box.querySelectorAll<HTMLElement>('code.language-mermaid')]
    if (blocks.length) void (async () => {
      const { default: mermaid } = await import('mermaid')
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'neutral', fontFamily: 'Inter Variable, sans-serif' })
      for (const b of blocks) {
        const host = b.closest('pre') ?? b
        const id = `mmd-${++seq}`
        try {
          const { svg } = await mermaid.render(id, b.textContent ?? '')
          if (!live) return
          const d = document.createElement('div')
          d.className = 'diagram'
          d.innerHTML = svg
          host.replaceWith(d)
        } catch (e) {
          document.getElementById(`d${id}`)?.remove()
          if (!live) return
          const p = document.createElement('p')
          p.className = 'error'
          p.textContent = `Ошибка в схеме: ${e instanceof Error ? e.message.split('\n')[0] : ''}`
          host.after(p)
        }
      }
    })()
    return () => { live = false }
  }, [html])
  return <div ref={ref} className="md" onClick={e => {
    const t = e.target as HTMLElement
    const a = t.closest('a')
    if (a) {
      const href = a.getAttribute('href') ?? ''
      if (e.ctrlKey || e.metaKey || e.shiftKey) return
      if (href.startsWith('#')) { e.preventDefault(); scrollToId(decodeURIComponent(href.slice(1))) }
      else if (/^\/(a|unit|person)\//.test(href)) { e.preventDefault(); void go(href) }
      else if (/^https?:/.test(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer' }
      return
    }
    if (t instanceof HTMLImageElement) zoom(t)
  }} />
}

export function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
}

function zoom(img: HTMLImageElement) {
  const d = document.createElement('dialog')
  d.className = 'lightbox'
  const big = document.createElement('img')
  big.src = img.src
  big.alt = img.alt
  d.append(big)
  d.onclick = () => d.close()
  d.onclose = () => d.remove()
  document.body.append(d)
  d.showModal()
}
