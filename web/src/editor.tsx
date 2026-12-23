import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { EditorView, keymap, lineNumbers, placeholder, drawSelection, highlightActiveLine } from '@codemirror/view'
import { EditorSelection, EditorState } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { tags as t } from '@lezer/highlight'
import { Bold, Check as CheckIcon, Code, Columns2, Eye, Heading, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered, Lock, Minus, Paperclip, Pencil, Quote, Send, SquareCode, Strikethrough, Table, Trash2, Workflow, X, FileSymlink, Sparkles, Plus } from 'lucide-react'
import { api, ApiError, post, size, type Access, type Article, type Attachment, type Rule } from './api'
import { Button, Empty, errorText, Loading, Menu, MenuItem, Modal, useUi } from './ui'
import { go, leave, Link, useApp, useData, useStored } from './state'
import { Content } from './content'
import { describeRules } from './article'
import { useUnitOptions } from './dialogs'
import { TagSet, usableTags } from './tags'

const look = syntaxHighlighting(HighlightStyle.define([
  { tag: t.heading, fontWeight: '650' }, { tag: t.strong, fontWeight: '650' }, { tag: t.emphasis, fontStyle: 'italic' }, { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.monospace, t.processingInstruction], color: 'var(--muted)' }, { tag: [t.link, t.url], color: 'var(--accent)' }, { tag: t.quote, color: 'var(--muted)' },
]))

const fileRef = (f: Attachment) => {
  const target = /[\s()]/.test(f.name) ? `<${f.name}>` : f.name
  return `${f.is_image ? '!' : ''}[${f.name.replace(/\.[^.]+$/, '').replace(/[[\]]/g, '')}](${target})`
}
const templates = {
  table: '| Колонка | Колонка |\n|---|---|\n| значение | значение |\n',
  code: '```bash\n\n```\n',
  mermaid: '```mermaid\ngraph LR\n  A[Заявка] --> B{Согласована?}\n  B -->|да| C[Выполнить]\n  B -->|нет| D[Вернуть автору]\n```\n',
}

type Mode = 'edit' | 'split' | 'view'

export function EditorPage({ id }: { id: number }) {
  const [ready, setReady] = useState(false)
  const [fail, setFail] = useState('')
  // Рабочая версия создаётся на сервере, если правку открыли по прямой ссылке.
  useEffect(() => { post(`/api/articles/${id}/edit`).then(() => setReady(true)).catch(e => { setFail(errorText(e)); if (!(e instanceof ApiError)) throw e }) }, [id])
  const { data, error } = useData<Article>(ready ? `/api/articles/${id}?view=working` : null)
  if (fail || error) return <div className="page"><Empty title={fail || error!.message}><Link to={`/a/${id}`}>К статье</Link></Empty></div>
  return data ? <Editor a={data} /> : <Loading />
}

function Editor({ a }: { a: Article }) {
  const { reload: reloadTree, refreshPulse, me, org } = useApp()
  const ui = useUi()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState(a.title)
  const [access, setAccess] = useState<Access>(a.access)
  const [tagIds, setTagIds] = useState(a.tags)
  const [files, setFiles] = useState(a.attachments)
  const [mode, setMode] = useStored<Mode>('editor-mode', innerWidth > 1300 ? 'split' : 'edit')
  const [html, setHtml] = useState(a.html)
  const [state, setState] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved')
  const [problem, setProblem] = useState('')
  const [dialog, setDialog] = useState<'access' | 'link' | null>(null)
  const [uploads, setUploads] = useState(0)
  const [aiText, setAi] = useState<{ title: string; text: string | null; insert: boolean } | null>(null)
  const base = `/api/articles/${a.id}`

  // Сохранение: последние значения лежат в ref, чтобы запрос всегда отправлял актуальный текст.
  const now = useRef({ title, access, tags: tagIds, text: a.content ?? '', lock: a.open!.lock, rev: 0, saved: 0 })
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  const timer = useRef(0)
  const save = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current)
    queue.current = queue.current.then(async () => {
      const n = now.current
      if (n.rev === n.saved) return true
      const rev = n.rev
      if (!n.title.trim()) { setState('error'); setProblem('Укажите заголовок'); return false }
      setState('saving')
      try {
        const r = await api<{ lock: number }>('PUT', `${base}/draft`, { title: n.title, content: n.text, access: n.access, tags: n.tags, lock: n.lock })
        n.lock = r.lock
        n.saved = rev
        setProblem('')
        setState(n.rev === rev ? 'saved' : 'dirty')
        return true
      } catch (e) {
        if (!(e instanceof ApiError)) throw e
        setState('error'); setProblem(e.message)
        return false
      }
    })
    return queue.current
  }, [base])
  const touch = useCallback(() => {
    now.current.rev++
    setState('dirty')
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void save(), 1500)
  }, [save])

  const preview = useRef(0)
  const render = useCallback(() => {
    clearTimeout(preview.current)
    preview.current = window.setTimeout(() => {
      const text = now.current.text
      post<{ html: string }>('/api/render', { article_id: a.id, content: text }).then(r => { if (text === now.current.text) setHtml(r.html) }).catch(() => { /* предпросмотр обновится при следующей правке */ })
    }, 350)
  }, [a.id])

  const insert = useCallback((s: string, block = false) => {
    const v = view.current!
    const { from, to } = v.state.selection.main
    const line = v.state.doc.lineAt(from)
    const text = block ? `${from > line.from ? '\n\n' : ''}${s}` : s
    v.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, scrollIntoView: true })
    v.focus()
  }, [])

  const upload = useCallback(async (list: Iterable<File>) => {
    for (const f of list) {
      setUploads(n => n + 1)
      await ui.run(async () => {
        const body = new FormData()
        const name = f.name === 'image.png' ? `снимок-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png` : f.name
        body.append('file', f, name)
        const x = await api<Attachment>('POST', `${base}/attachments`, body)
        setFiles(l => [...l, x])
        insert(fileRef(x) + (x.is_image ? '\n' : ' '))
      })
      setUploads(n => n - 1)
    }
  }, [base, insert, ui])

  useEffect(() => {
    const wrap = (m: string) => (v: EditorView) => {
      v.dispatch(v.state.changeByRange(r => {
        const s = v.state.sliceDoc(r.from, r.to), L = m.length
        if (v.state.sliceDoc(r.from - L, r.from) === m && v.state.sliceDoc(r.to, r.to + L) === m)
          return { changes: [{ from: r.from - L, to: r.from }, { from: r.to, to: r.to + L }], range: EditorSelection.range(r.from - L, r.to - L) }
        return { changes: { from: r.from, to: r.to, insert: m + s + m }, range: EditorSelection.range(r.from + L, r.to + L) }
      }))
      return true
    }
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: a.content ?? '',
        extensions: [
          lineNumbers(), history(), drawSelection(), highlightActiveLine(), highlightSelectionMatches(), EditorView.lineWrapping, look, markdown({ base: markdownLanguage }),
          EditorView.contentAttributes.of({ 'aria-label': 'Текст статьи', spellcheck: 'true', lang: 'ru' }),
          placeholder('Пишите в Markdown. Картинки и файлы можно вставить из буфера или перетащить сюда.'),
          keymap.of([
            { key: 'Mod-b', run: wrap('**') }, { key: 'Mod-i', run: wrap('*') }, { key: 'Mod-e', run: wrap('`') },
            { key: 'Mod-s', run: () => { void save(); return true } }, indentWithTab, ...searchKeymap, ...historyKeymap, ...defaultKeymap,
          ]),
          EditorView.updateListener.of(u => { if (u.docChanged) { now.current.text = u.state.doc.toString(); touch(); render() } }),
          EditorView.domEventHandlers({
            paste: e => { const l = [...(e.clipboardData?.files ?? [])]; if (!l.length) return false; e.preventDefault(); void upload(l); return true },
            drop: (e, v) => {
              const l = [...(e.dataTransfer?.files ?? [])]
              if (!l.length) return false
              e.preventDefault()
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY })
              if (pos !== null) v.dispatch({ selection: { anchor: pos } })
              void upload(l)
              return true
            },
          }),
        ],
      }),
    })
    view.current = v
    if (a.content) v.focus()
    return () => v.destroy()
    // Редактор создаётся один раз на статью.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    leave.before = async () => {
      if (await save()) return true
      return await ui.ask({ title: 'Изменения не сохранены', text: now.current.title.trim() ? 'Не удалось сохранить последние изменения. Уйти со страницы и потерять их?' : 'Без заголовка статья не сохраняется. Уйти и потерять изменения?', ok: 'Уйти', danger: true }) !== null
    }
    const warn = (e: BeforeUnloadEvent) => { if (now.current.rev !== now.current.saved) { void save(); e.preventDefault() } }
    addEventListener('beforeunload', warn)
    return () => { leave.before = null; removeEventListener('beforeunload', warn); void save().then(() => reloadTree()).catch(() => { /* сессия могла закончиться */ }) }
  }, [save, ui, reloadTree])

  const wrapSel = (l: string, r = l) => {
    const v = view.current!
    const { from, to } = v.state.selection.main
    v.dispatch({ changes: { from, to, insert: l + v.state.sliceDoc(from, to) + r }, selection: { anchor: from + l.length, head: to + l.length } })
    v.focus()
  }
  const prefix = (p: string | ((i: number) => string)) => {
    const v = view.current!
    const { from, to } = v.state.selection.main
    const changes = []
    const first = v.state.doc.lineAt(from).number, last = v.state.doc.lineAt(to).number
    for (let n = first; n <= last; n++) changes.push({ from: v.state.doc.line(n).from, insert: typeof p === 'string' ? p : p(n - first) })
    v.dispatch({ changes })
    v.focus()
  }
  const removeFile = (f: Attachment) => void ui.run(async () => { await api('DELETE', `/api/attachments/${f.id}`); setFiles(l => l.filter(x => x.id !== f.id)); render() })

  const finish = async (fn: (() => Promise<unknown>) | null, done: string) => {
    if (!(await save())) return
    await ui.run(async () => {
      if (fn) await fn()
      await Promise.all([reloadTree(), refreshPulse()])
      await go(fn && a.can.direct ? `/a/${a.id}` : `/a/${a.id}?view=working`)
    }, done)
  }
  const discard = async () => {
    const live = a.status === 'published'
    if (await ui.ask({ title: live ? 'Отменить правку?' : 'Удалить черновик?', text: live ? 'Изменения и новые файлы пропадут. Опубликованная версия останется.' : 'Черновик попадёт в корзину.', ok: live ? 'Отменить правку' : 'Удалить', danger: true }) === null) return
    clearTimeout(timer.current)
    now.current.saved = now.current.rev
    await ui.run(async () => {
      if (live) await post(`${base}/discard`); else await api('DELETE', base)
      await reloadTree()
      await go(live ? `/a/${a.id}` : '/mine')
    }, live ? 'Правка отменена' : 'Черновик удалён')
  }
  const ask = async (task: string, name: string, insertable: boolean) => {
    setAi({ title: name, text: null, insert: insertable })
    try { const r = await post<{ text: string }>('/api/ai', { article_id: a.id, task, content: now.current.text }); setAi({ title: name, text: r.text, insert: insertable }) }
    catch (e) { setAi(null); ui.toast(errorText(e), 'error'); if (!(e instanceof ApiError)) throw e }
  }

  const tool = (label: string, icon: ReactNode, fn: () => void) => <Button kind="ghost" title={label} aria-label={label} icon={icon} onClick={fn} />
  const byOther = a.open && a.open.editor.id !== me.id
  return <div className={`editor mode-${mode}`}>
    <header className="ed-head">
      <input className="ed-title" value={title} maxLength={200} placeholder="Заголовок" aria-label="Заголовок" onChange={e => { setTitle(e.target.value); now.current.title = e.target.value; touch() }} />
      <span className={`ed-state s-${state}`} role="status">{state === 'saved' ? 'Сохранено' : state === 'saving' ? 'Сохраняю…' : state === 'dirty' ? 'Есть изменения' : problem}</span>
      <Button kind="ghost" icon={<X size={16} />} onClick={() => void discard()}>{a.status === 'published' ? 'Отменить правку' : 'Удалить'}</Button>
      <Button onClick={() => void finish(null, 'Черновик сохранён')}>Закрыть</Button>
      {a.can.direct ? <Button kind="primary" icon={<CheckIcon size={16} />} disabled={uploads > 0} onClick={() => void finish(() => post(`${base}/publish`, { lock: now.current.lock }), 'Опубликовано')}>Опубликовать</Button>
        : <Button kind="primary" icon={<Send size={16} />} disabled={uploads > 0} onClick={() => void finish(() => post(`${base}/submit`), 'Отправлено на модерацию')}>На модерацию</Button>}
    </header>
    {a.open?.state === 'rejected' && a.open.comment && <div className="banner banner-rejected"><div><strong>{a.open.decided_by?.name} просит доработать</strong><blockquote>{a.open.comment}</blockquote></div></div>}
    {byOther && a.open?.state !== 'rejected' && <div className="banner"><div>Эту версию начал {a.open!.editor.name}. Вы продолжаете её.</div></div>}
    <div className="ed-tags"><span className="muted">Теги</span><TagSet value={tagIds} options={usableTags(org, a.unit_id)} unit={a.unit_id} onChange={v => { setTagIds(v); now.current.tags = v; touch() }} /></div>
    <div className="ed-tools" role="toolbar" aria-label="Форматирование">
      <Menu align="left" label="Заголовок" trigger={<Heading size={16} />}>{[1, 2, 3].map(n => <MenuItem key={n} onClick={() => prefix('#'.repeat(n) + ' ')}>Заголовок {n}</MenuItem>)}</Menu>
      {tool('Жирный (Ctrl+B)', <Bold size={16} />, () => wrapSel('**'))}{tool('Курсив (Ctrl+I)', <Italic size={16} />, () => wrapSel('*'))}{tool('Зачёркнутый', <Strikethrough size={16} />, () => wrapSel('~~'))}{tool('Код (Ctrl+E)', <Code size={16} />, () => wrapSel('`'))}
      <i />{tool('Список', <List size={16} />, () => prefix('- '))}{tool('Нумерованный список', <ListOrdered size={16} />, () => prefix(i => `${i + 1}. `))}{tool('Список задач', <ListChecks size={16} />, () => prefix('- [ ] '))}{tool('Цитата', <Quote size={16} />, () => prefix('> '))}{tool('Разделитель', <Minus size={16} />, () => insert('\n---\n\n', true))}
      <i />{tool('Ссылка', <Link2 size={16} />, () => wrapSel('[', '](https://)'))}{tool('Ссылка на статью', <FileSymlink size={16} />, () => setDialog('link'))}{tool('Таблица', <Table size={16} />, () => insert(templates.table, true))}{tool('Блок кода', <SquareCode size={16} />, () => insert(templates.code, true))}{tool('Схема (Mermaid)', <Workflow size={16} />, () => insert(templates.mermaid, true))}
      {a.can.upload && tool('Картинка или файл', <ImagePlus size={16} />, () => picker.current?.click())}
      <input ref={picker} type="file" multiple hidden onChange={e => { const l = [...(e.target.files ?? [])]; e.target.value = ''; void upload(l) }} />
      {me.ai && <Menu align="left" label="Помощник ИИ" trigger={<Sparkles size={16} />}>
        <MenuItem onClick={() => void ask('proofread', 'Проверка грамотности', false)}>Проверить грамотность</MenuItem>
        <MenuItem onClick={() => void ask('content', 'Проверка содержания', false)}>Проверить содержание</MenuItem>
        <MenuItem onClick={() => void ask('summary', 'Краткое изложение', true)}>Краткое изложение</MenuItem>
        <MenuItem onClick={() => void ask('diagram', 'Схема по тексту', true)}>Предложить схему</MenuItem>
        <MenuItem onClick={() => void ask('table', 'Таблица по тексту', true)}>Свести данные в таблицу</MenuItem>
      </Menu>}
      <span className="grow" />
      <div className="seg" role="group" aria-label="Вид">
        {([['edit', 'Текст', <Pencil key="e" size={15} />], ['split', 'Рядом', <Columns2 key="s" size={15} />], ['view', 'Просмотр', <Eye key="v" size={15} />]] as const).map(([m, l, i]) => <button key={m} type="button" aria-pressed={mode === m} title={l} onClick={() => setMode(m)}>{i}<span>{l}</span></button>)}
      </div>
    </div>
    <div className="ed-body">
      <div className="ed-text" ref={host} />
      <div className="ed-view"><h1>{title}</h1><Content html={html} /></div>
    </div>
    <footer className="ed-foot">
      <div className="ed-files"><Paperclip size={15} />{files.length === 0 && uploads === 0 && <span className="hint">Файлов нет</span>}
        {files.map(f => <span key={f.id} className="chip" title={`${f.name}, ${size(f.size)}`}><button type="button" onClick={() => insert(fileRef(f))} title="Вставить в текст">{f.name}</button><button type="button" aria-label={`Удалить ${f.name}`} onClick={() => removeFile(f)}><X size={12} /></button></span>)}
        {uploads > 0 && <span className="chip is-loading">Загружаю: {uploads}</span>}</div>
      <button type="button" className="ed-access" onClick={() => setDialog('access')}><Lock size={14} />Читают: {describeRules(access.read, org)}. Выгружают: {describeRules(access.export, org)}</button>
    </footer>
    {dialog === 'access' && <AccessDialog value={access} onClose={() => setDialog(null)} onSave={v => { setAccess(v); now.current.access = v; touch(); setDialog(null) }} />}
    {dialog === 'link' && <LinkDialog onClose={() => setDialog(null)} onPick={(n, s) => { insert(`[${s.replace(/[[\]]/g, '')}](/a/${n})`); setDialog(null) }} />}
    {aiText && <Modal wide title={aiText.title} onClose={() => setAi(null)} footer={aiText.text && <><Button onClick={() => void navigator.clipboard?.writeText(aiText.text!).then(() => ui.toast('Скопировано'))}>Скопировать</Button>{aiText.insert && <Button kind="primary" onClick={() => { insert(aiText.text! + '\n', true); setAi(null) }}>Вставить в статью</Button>}</>}>
      {aiText.text ? <Rendered text={aiText.text} /> : <><Loading /><p className="hint">Модель читает статью. Это может занять до нескольких минут.</p></>}
      {aiText.text && <p className="hint">Ответ составила модель. Проверьте его перед использованием.</p>}
    </Modal>}
  </div>
}

function Rendered({ text }: { text: string }) {
  const [html, setHtml] = useState('')
  useEffect(() => { post<{ html: string }>('/api/render', { content: text }).then(r => setHtml(r.html)).catch(() => setHtml('')) }, [text])
  return html ? <Content html={html} /> : <pre className="pre">{text}</pre>
}

function LinkDialog({ onClose, onPick }: { onClose: () => void; onPick: (id: number, title: string) => void }) {
  const { org } = useApp()
  const [q, setQ] = useState('')
  const list = [...org.articles.values()].filter(a => a.status === 'published' && a.title.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 30)
  return <Modal title="Ссылка на статью" onClose={onClose}><input autoFocus type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Заголовок" aria-label="Заголовок" />
    <ul className="pick">{list.map(a => <li key={a.id}><button type="button" onClick={() => onPick(a.id, a.title)}>{a.title}<small>{org.path(a.unit_id)}</small></button></li>)}</ul>{list.length === 0 && <p className="hint">Ничего не нашлось</p>}</Modal>
}

const presets: { name: string; hint: string; access: Access }[] = [
  { name: 'Все читают, свой отдел выгружает', hint: 'Обычный вариант', access: { read: [{ subject: 'all', id: 0 }], export: [{ subject: 'own', id: 0 }] } },
  { name: 'Все читают и выгружают', hint: '', access: { read: [{ subject: 'all', id: 0 }], export: [{ subject: 'all', id: 0 }] } },
  { name: 'Только свой отдел', hint: '', access: { read: [{ subject: 'own', id: 0 }], export: [{ subject: 'own', id: 0 }] } },
  { name: 'Только руководители', hint: '', access: { read: [{ subject: 'heads', id: 0 }], export: [{ subject: 'heads', id: 0 }] } },
  { name: 'Только автор и его руководство', hint: '', access: { read: [], export: [] } },
]

function AccessDialog({ value, onClose, onSave }: { value: Access; onClose: () => void; onSave: (a: Access) => void }) {
  const [v, setV] = useState(value)
  return <Modal wide title="Кто видит статью" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button kind="primary" onClick={() => onSave(v)}>Применить</Button></>}>
    <div className="presets">{presets.map(p => <button key={p.name} type="button" aria-pressed={JSON.stringify(p.access) === JSON.stringify(v)} onClick={() => setV(p.access)}>{p.name}{p.hint && <small>{p.hint}</small>}</button>)}</div>
    <div className="cols">
      <RuleList title="Читают текст" rules={v.read} onChange={read => setV({ ...v, read })} />
      <RuleList title="Выгружают PDF и файлы" rules={v.export} onChange={x => setV({ ...v, export: x })} />
    </div>
    <p className="hint">Автор, его руководители и администратор видят статью всегда. Выгружать может только тот, кто может читать. Настройки вступят в силу вместе с публикацией.</p>
  </Modal>
}

function RuleList({ title, rules, onChange }: { title: string; rules: Rule[]; onChange: (r: Rule[]) => void }) {
  const { org } = useApp()
  const units = useUnitOptions(() => true)
  const all = rules.some(r => r.subject === 'all')
  const add = (s: string) => {
    if (!s) return
    const [subject, id] = s.split(':')
    const r = { subject: subject as Rule['subject'], id: Number(id) }
    if (!rules.some(x => x.subject === r.subject && x.id === r.id)) onChange(r.subject === 'all' ? [r] : [...rules.filter(x => x.subject !== 'all'), r])
  }
  return <section className="rules"><h4>{title}</h4>
    <ul>{rules.map((r, i) => <li key={`${r.subject}${r.id}`}>{describeRules([r], org)}<button type="button" aria-label="Убрать" onClick={() => onChange(rules.filter((_, k) => k !== i))}><Trash2 size={14} /></button></li>)}{rules.length === 0 && <li className="hint">Только автор и его руководство</li>}</ul>
    {!all && <div className="add"><Plus size={15} /><select value="" aria-label={`Добавить: ${title}`} onChange={e => add(e.target.value)}>
      <option value="">Добавить…</option><option value="all:0">Все сотрудники</option><option value="own:0">Своё подразделение</option><option value="heads:0">Все руководители</option>
      <optgroup label="Подразделение с вложенными">{units.map(u => <option key={u.id} value={`unit:${u.id}`}>{u.label}</option>)}</optgroup>
      <optgroup label="Руководители внутри подразделения">{units.map(u => <option key={u.id} value={`heads:${u.id}`}>{u.label}</option>)}</optgroup>
      <optgroup label="Сотрудник">{[...org.people.values()].filter(p => p.active && p.role !== 'admin').map(p => <option key={p.id} value={`user:${p.id}`}>{p.name}</option>)}</optgroup>
    </select></div>}
  </section>
}
