import { useEffect, useRef, useState } from 'react'
import { dateTime, post } from './api'
import { Button, Field, Loading, useUi } from './ui'
import { go, useData } from './state'

interface Status { port: number; scheme: string; trial?: number; until?: number; old?: number; old_until?: number; firewall: 'open' | 'manual'; busy?: number; fixed?: string; here: boolean }
const address = (s: Status, port: number, path = '') => `${s.scheme}://${location.hostname}${port === (s.scheme === 'https' ? 443 : 80) ? '' : `:${port}`}${path}`

/** Смена порта. Новый адрес открывается рядом со старым; старый закрывается, только когда администратор зашёл по новому. */
export function PortPanel({ checking }: { checking: boolean }) {
  const ui = useUi()
  const { data, reload, setData } = useData<Status>('/api/port')
  const [port, setPort] = useState('')
  const once = useRef(false)
  useEffect(() => {
    if (!checking || once.current) return
    once.current = true
    void ui.run(async () => { const s = await post<Status>('/api/port/confirm'); setData(s); ui.toast(`Вики работает на порту ${s.port}`) }).then(() => go('/settings', true))
  }, [checking, ui, setData])
  if (!data) return <section className="panel"><h2>Подключение</h2><Loading /></section>
  const n = Number(port)
  const start = async () => {
    const text = <>Вики откроется по адресу <strong>{address(data, n)}</strong>, страница перейдёт туда сама. Если браузер предупредит о сертификате, согласитесь, как при первом входе. Пока вы не зайдёте по новому адресу, прежний продолжит работать, а через 5 минут всё вернётся как было.</>
    if (await ui.ask({ title: `Сменить порт на ${n}?`, text, ok: 'Проверить новый адрес' }) === null) return
    await ui.run(async () => { const s = await post<Status>('/api/port', { port: n }); setData(s); location.assign(address(s, n, '/settings?port=check')) })
  }
  return <section className="panel"><h2>Подключение</h2>
    <p>Адрес вики сейчас: <strong>{address(data, data.port)}</strong>{location.hostname === 'localhost' && '. С других компьютеров вместо localhost нужен адрес этого сервера.'}</p>
    {data.fixed ? <p className="hint">{data.fixed}</p> : <>
      {data.busy && <p className="warn-text">Порт {data.busy} из настроек занят другой программой, поэтому вики работает на порту {data.port}.</p>}
      {data.old && <p className="warn-text">Порт сменился. Прежний адрес с портом {data.old} переводит на новый до {dateTime(data.old_until!)}, затем закроется. Сообщите сотрудникам новый адрес.{data.here && ' Вы проверили его на самом сервере, проверьте ещё с другого компьютера.'}</p>}
      {data.trial ? <><p className="warn-text">Порт {data.trial} ждёт проверки до {dateTime(data.until!)}. Если новый адрес не открывается, просто отмените.</p>
        <div className="actions"><Button kind="primary" onClick={() => location.assign(address(data, data.trial!, '/settings?port=check'))}>Открыть новый адрес</Button><Button onClick={() => void ui.run(async () => { await post('/api/port/cancel'); await reload() }, 'Порт остался прежним')}>Отменить</Button></div></>
        : <><Field label="Порт" hint={`Сейчас ${data.port}. С портом 443 в адресе не нужно писать номер, с любым другим нужно`}><input type="number" min={1} max={65535} value={port} placeholder={String(data.port)} onChange={e => setPort(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && n && n !== data.port) void start() }} /></Field>
          <div className="actions"><Button disabled={!n || n === data.port} onClick={() => void start()}>Сменить порт</Button></div></>}
      <p className="hint">{data.firewall === 'open' ? 'Порт в брандмауэре Windows вики откроет сама, для частной и доменной сети.' : <>Порт должен быть открыт в брандмауэре сервера. В Ubuntu и Debian: <code>sudo ufw allow {n || data.port}/tcp</code></>}</p></>}
  </section>
}
