import { api } from '../api.js';
import { icon, esc, statusBadge, unitTypeIcon, articleRowCard, fmtDate, relativeTime } from '../ui.js';

function greeting() {
  const hour = new Date().getHours();
  if (hour < 5) return 'Доброй ночи';
  if (hour < 12) return 'Доброе утро';
  if (hour < 18) return 'Добрый день';
  return 'Добрый вечер';
}

export async function render(ctx) {
  const { user } = ctx;
  const [latest, mine] = await Promise.all([
    api('/api/articles?limit=6&sort=recent').catch(() => ({ items: [], total: 0 })),
    api('/api/articles?mine=1&limit=100').catch(() => ({ items: [], total: 0 })),
  ]);
  const nav = ctx.nav || {};
  const myItems = mine.items || [];
  const ownPending = myItems.filter((a) => a.status === 'pending').length;
  const ownDrafts = myItems.filter((a) => a.status === 'draft').length;
  const ownRejected = myItems.filter((a) => a.status === 'rejected').length;
  const ownPublished = myItems.filter((a) => a.status === 'published').length;
  const mgmt = ['admin', 'manager'].includes(user.role);
  const firstName = user.full_name.split(/\s+/)[0] || user.full_name;
  const rootUnits = (nav.units || []).filter((u) => u.parent_id === null).slice(0, 5);
  const roleText = user.role === 'admin'
    ? 'как администратор: структура, люди, доступы и аудит — под вашим контролем.'
    : user.role === 'manager'
      ? 'как руководитель: следите за публикациями сотрудников и делитесь знаниями отдела.'
      : 'пишите, предлагайте и находите нужное — перед публикацией статью проверит руководитель.';
  const moderationCard = mgmt && nav.moderation_count > 0
    ? `<a class="moderation-cta" href="/moderation" data-link>
        <span class="num">${nav.moderation_count}</span>
        <div><strong>Ожидают вашего решения</strong><small>Новые статьи и предложенные правки</small></div>
        <span style="margin-left:auto;color:#8a94ac">${icon('chevron-right')}</span>
      </a>`
    : mgmt
      ? `<div class="notice success" style="margin-bottom:12px">${icon('check-circle')}<div>Очередь модерации пуста — все материалы проверены.</div></div>`
      : '';
  const attentionCard = mgmt
    ? `<div class="aside-card">
        <div class="aside-card-head"><h3>${icon('shield')} Требует внимания</h3></div>
        <div class="aside-card-body">
          ${moderationCard || `<div class="notice">${icon('info')}<div>Новые статьи и правки, требующие вашего решения, появятся здесь.</div></div>`}
          <a class="btn btn-soft btn-block" href="/moderation" data-link>${icon('shield')} Открыть модерацию</a>
        </div>
      </div>`
    : `<div class="aside-card">
        <div class="aside-card-head"><h3>${icon('sparkles')} Как опубликовать статью</h3></div>
        <div class="aside-card-body">
          <ol style="margin:0 0 13px;padding-left:18px;color:#627188;font-size:12.3px;line-height:1.65">
            <li>Создайте черновик и опишите материал.</li>
            <li>Отправьте его на проверку руководителю.</li>
            <li>После одобрения статья появится в базе знаний, а коллеги получат уведомление.</li>
          </ol>
          <a class="btn btn-soft btn-block" href="/articles/new" data-link>${icon('plus')} Создать статью</a>
        </div>
      </div>`;

  const stats = [
    { icon: 'library', tone: 'blue', value: nav.published_count ?? 0, label: 'Доступно статей', note: 'в базе знаний' },
    { icon: 'bell', tone: 'violet', value: nav.unread_total ?? 0, label: 'Новых статей', note: (nav.unread_total ?? 0) > 0 ? 'ещё не прочитано' : 'вы всё прочитали' },
    { icon: 'file-text', tone: 'green', value: nav.own_articles_count ?? 0, label: 'Мои материалы', note: `${ownDrafts} черн. · ${ownPending} на проверке` },
    mgmt
      ? { icon: 'shield', tone: (nav.moderation_count ?? 0) > 0 ? 'amber' : 'green', value: nav.moderation_count ?? 0, label: 'На модерации', note: (nav.moderation_count ?? 0) > 0 ? 'требуют решения' : 'очередь пуста' }
      : { icon: 'check-circle', tone: 'amber', value: ownPublished, label: 'Опубликовано мной', note: ownRejected > 0 ? `${ownRejected} отклонено — нужно поправить` : 'ваш вклад в базу знаний' },
  ];

  const statsHtml = stats.map((s) => `
    <div class="stat-card">
      <span class="stat-icon ${s.tone}">${icon(s.icon)}</span>
      <div class="stat-body">
        <div class="stat-value">${s.value}</div>
        <div class="stat-label">${s.label}</div>
        <div class="stat-note">${s.note}</div>
      </div>
    </div>`).join('');

  const latestHtml = (latest.items || []).length
    ? `<div class="article-list">${latest.items.map((a) => articleRowCard(a)).join('')}</div>`
    : `<div class="card empty-state">
        <div class="empty-state-icon">${icon('file-plus')}</div>
        <h3>В базе знаний пока нет статей</h3>
        <p>Станьте первым автором: опишите процесс, инструкцию или полезный опыт команды.</p>
        <a class="btn btn-primary" href="/articles/new" data-link>${icon('plus')} Создать статью</a>
      </div>`;

  const mineHtml = myItems.length
    ? `<div class="mini-list">${myItems.slice(0, 4).map((a) => `
        <a class="mini-item" href="/article/${a.id}" data-link>
          <div class="grow">
            <div class="mini-title">${esc(a.title)}</div>
            <div class="mini-sub">${esc(a.unit_name || '')} · ${relativeTime(a.updated_at)}</div>
          </div>
          ${a.status !== 'published' ? statusBadge(a.status) : ''}
        </a>`).join('')}</div>
      ${myItems.length > 4 ? `<div style="padding-top:8px"><a class="link-btn" href="/articles/new" data-link>Создать ещё материал</a></div>` : ''}`
    : `<div class="empty-state" style="padding:18px 4px 8px"><p style="margin-bottom:10px">У вас ещё нет материалов. Начните с небольшой инструкции или заметки.</p><a class="btn btn-soft btn-sm" href="/articles/new" data-link>${icon('plus')} Новая статья</a></div>`;

  const unitsHtml = rootUnits.length
    ? `<div class="unit-chip-list">${rootUnits.map((u) => `
        <a class="unit-chip-row" href="/unit/${u.id}" data-link>
          ${icon(unitTypeIcon(u.type))}<span class="truncate">${esc(u.name)}</span>
          <span class="unit-chip-meta">${u.article_count} ст.</span>
          ${u.unread > 0 ? `<span class="unread-badge">${u.unread > 99 ? '99+' : u.unread}</span>` : ''}
        </a>`).join('')}
      </div>${rootUnits.length < (nav.units || []).filter((u) => u.parent_id === null).length ? `<div style="padding-top:8px"><a class="link-btn" href="/articles" data-link>Все подразделения →</a></div>` : ''}`
    : `<div class="empty-state" style="padding:15px 4px 5px"><p>Структура ещё не настроена.${user.role === 'admin' ? ' Создайте первое подразделение.' : ' Обратитесь к администратору.'}</p>${user.role === 'admin' ? `<a class="btn btn-soft btn-sm" href="/structure" data-link>${icon('plus')} Создать подразделение</a>` : ''}</div>`;

  return {
    title: 'Обзор',
    html: `<div class="page">
      <section class="hero">
        <div class="hero-content">
          <div class="hero-kicker">${icon('sparkles')} Единое пространство знаний</div>
          <h1 class="hero-title">${greeting()}, ${esc(firstName)}</h1>
          <p class="hero-text">Вы в КорпВики — ${roleText}</p>
          <div class="hero-actions">
            <a class="btn btn-primary btn-lg" href="/articles/new" data-link>${icon('plus')} Новая статья</a>
            ${mgmt && (nav.moderation_count ?? 0) > 0
              ? `<a class="btn btn-hero-ghost btn-lg" href="/moderation" data-link>${icon('shield')} Проверить материалы <span style="background:rgba(255,255,255,.2);border-radius:9px;padding:1px 7px;font-size:11px">${nav.moderation_count}</span></a>`
              : `<a class="btn btn-hero-ghost btn-lg" href="/articles" data-link>${icon('library')} Открыть базу знаний</a>`}
          </div>
        </div>
        <div class="hero-art" aria-hidden="true">
          <div class="hero-book">
            <div class="page left"></div><div class="page right"></div><div class="spine"></div>
            <span class="line l1"></span><span class="line l2"></span><span class="line l3"></span>
            <span class="line l4"></span><span class="line l5"></span><span class="line l6"></span>
          </div>
          <span class="hero-float f1">${icon('sparkles')}</span>
          <span class="hero-float f2">${icon('check')}</span>
        </div>
      </section>

      <section class="stats-grid" aria-label="Ключевые показатели">${statsHtml}</section>

      <div class="home-grid">
        <div class="home-main">
          <div class="section-head">
            <h2>${icon('clock')} Последние публикации</h2>
            <a class="see-all" href="/articles" data-link>Все статьи ${icon('arrow-right')}</a>
          </div>
          ${latestHtml}
        </div>
        <aside class="home-aside" aria-label="Дополнительная информация">
          ${attentionCard}
          <div class="aside-card">
            <div class="aside-card-head"><h3>${icon('file-text')} Мои материалы</h3><a class="see-all" href="/articles/new" data-link>${icon('plus')} Создать</a></div>
            <div class="aside-card-body">${mineHtml}</div>
          </div>
          <div class="aside-card">
            <div class="aside-card-head"><h3>${icon('building')} Подразделения</h3><a class="see-all" href="/articles" data-link>Все ${icon('arrow-right')}</a></div>
            <div class="aside-card-body">${unitsHtml}</div>
          </div>
        </aside>
      </div>
    </div>`,
  };
}
