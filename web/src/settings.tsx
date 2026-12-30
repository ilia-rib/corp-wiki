import { useEffect, useState } from 'react'
import { DatabaseBackup, Download, Save } from 'lucide-react'
import { api, dateTime, download, post, size } from './api'
import { Button, Check, Empty, Field, Loading, useUi } from './ui'
import { Link, useApp, useData } from './state'
import { PortPanel } from './port'

type S = Record<string, string> & { your_ip: string }

export function SettingsPage({ checkPort }: { checkPort: boolean }) {
  const ui = useUi()
  const { reloadMe, me } = useApp()
  const { data, reload } = useData<S & { ai_key_set: boolean }>('/api/settings')
  const [f, setF] = useState<Record<string, string> | null>(null)
  useEffect(() => { if (data) { const { your_ip: _a, ai_key_set: _b, ...rest } = data; void _a; void _b; setF({ ...rest, ai_key: '' }) } }, [data])
  if (!f || !data) return <Loading />
  const text = (k: string, p = {}) => <input value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} {...p} />
  const flag = (k: string, label: string) => <Check checked={f[k] === '1'} onChange={v => setF({ ...f, [k]: v ? '1' : '0' })}>{label}</Check>
  const save = () => ui.run(async () => { await api('PUT', '/api/settings', f); await Promise.all([reload(), reloadMe()]) }, 'Настройки сохранены')
  return <div className="page">
    <header className="page-head"><h1>Настройки</h1><Button kind="primary" icon={<Save size={16} />} onClick={() => void save()}>Сохранить</Button></header>
    <section className="panel"><h2>Общие</h2>
      <Field label="Название организации" hint="Видно в шапке, на странице входа и в PDF">{text('org_name')}</Field>
      {flag('review_heads', 'Статьи руководителей проверяет вышестоящий руководитель')}
      <Field label="Предел размера файла, МБ">{text('max_upload_mb', { type: 'number', min: 1, max: 4096 })}</Field></section>
    <PortPanel checking={checkPort} />
    <section className="panel"><h2>Безопасность</h2>
      <h3>Двухфакторная защита</h3>
      {flag('require_2fa_admin', 'Требовать 2FA от администраторов')}{flag('require_2fa_heads', 'Требовать 2FA от руководителей')}{flag('require_2fa_employees', 'Требовать 2FA от сотрудников')}
      {f.require_2fa_admin !== '1' && <p className="warn-text">Без 2FA одного пароля администратора хватит, чтобы получить доступ ко всей вики.{data.require_2fa_admin !== '1' && me.totp && <> У вас она пока включена, выключить её можно <Link to="/profile">в профиле</Link>.</>}</p>}
      <h3>Простые пароли</h3>
      {flag('simple_passwords_employees', 'Разрешить сотрудникам простые пароли, например 123')}{flag('simple_passwords_heads', 'Разрешить руководителям простые пароли')}
      {f.simple_passwords_employees === '1' || f.simple_passwords_heads === '1' ? <p className="warn-text">Простой пароль легко подобрать, и под чужим именем сможет войти любой в сети. Если снять разрешение, система попросит заменить такие пароли.</p> : <p className="hint">Для администраторов пароль всегда строгий.</p>}
      <Field label="Откуда может входить администратор" hint={`Адреса или сети через запятую, например 192.168.1.10, 10.0.5.0/24. Пусто — отовсюду. Ваш адрес сейчас: ${data.your_ip}`}>{text('admin_networks')}</Field></section>
    <section className="panel"><h2>Помощник ИИ</h2>
      <p className="hint">Необязательно. Подходит локальная модель (Ollama, LM Studio, vLLM) или облачная. Кнопка помощника появится в редакторе.</p>
      {flag('ai_enabled', 'Включить помощника')}
      <Field label="Тип подключения"><select value={f.ai_kind} onChange={e => setF({ ...f, ai_kind: e.target.value })}><option value="openai">Локальная или облачная, протокол OpenAI</option><option value="anthropic">Claude API</option></select></Field>
      <Field label="Адрес сервера" hint={f.ai_kind === 'openai' ? 'Для Ollama на этом же сервере: http://127.0.0.1:11434/v1' : 'Можно оставить пустым'}>{text('ai_url')}</Field>
      <Field label="Модель" hint="Точное название, как его ждёт сервер модели">{text('ai_model')}</Field>
      <Field label="Ключ доступа" hint={data.ai_key_set ? 'Ключ сохранён. Оставьте поле пустым, чтобы не менять, или введите «-», чтобы удалить' : 'Локальным моделям обычно не нужен'}>{text('ai_key', { type: 'password', autoComplete: 'off' })}</Field>
      <p className="warn-text">С облачной моделью текст статьи уходит за пределы вашей сети. Для внутренних документов выбирайте локальную.</p>
      <Button onClick={() => void save().then(ok => { if (ok) void ui.run(async () => { const r = await post<{ text: string }>('/api/ai/test'); ui.toast(`Модель ответила: ${r.text}`) }) })}>Сохранить и проверить связь</Button></section>
    <section className="panel"><h2>Резервные копии</h2>{flag('auto_backup', 'Делать копию каждый день')}<Field label="Сколько копий хранить">{text('backup_keep', { type: 'number', min: 1, max: 365 })}</Field><Backups /></section>
    <p className="hint">Версия {me.version}</p>
  </div>
}

function Backups() {
  const ui = useUi()
  const { data, reload } = useData<{ name: string; size: number; at: number }[]>('/api/backups')
  const [busy, setBusy] = useState(false)
  return <><Button icon={<DatabaseBackup size={16} />} disabled={busy} onClick={() => { setBusy(true); void ui.run(async () => { await post('/api/backups'); await reload() }, 'Копия готова').finally(() => setBusy(false)) }}>{busy ? 'Копирую…' : 'Сделать копию сейчас'}</Button>
    <p className="hint">Копия содержит все статьи, файлы и ключ шифрования. Храните её в защищённом месте и не на том же диске.</p>
    {data && (data.length ? <ul className="plain">{data.map(b => <li key={b.name}><span className="grow">{dateTime(b.at)} <span className="muted">{size(b.size)}</span></span><Button kind="ghost" aria-label={`Скачать копию от ${dateTime(b.at)}`} title="Скачать" icon={<Download size={16} />} onClick={() => void ui.run(() => download(`/api/backups/${b.name}`))} /></li>)}</ul> : <Empty title="Копий пока нет" />)}</>
}
