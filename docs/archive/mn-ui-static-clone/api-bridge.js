/**
 * api-bridge.js —— 给 full.html 模板接上本站真实 API。
 *
 * 模板原文一字不改；本脚本在 DOMContentLoaded 后把静态假数据换成真实数据：
 *   侧栏用户名、公共资源报数/最新条目、今日统计、词本列表、语法册列表、
 *   个人记录、记忆曲线统计、反馈提交、支持信息。
 * 使用与主站相同的 localStorage token（mw.token）与 /api 前缀，接口 401 时
 * 显示占位而不崩页（未登录也能看模板版式）。
 */
(function () {
  'use strict'

  var TOKEN_KEY = 'mw.token'
  function token() {
    try { return localStorage.getItem(TOKEN_KEY) } catch (e) { return null }
  }
  async function api(path, opts) {
    opts = opts || {}
    var headers = { Accept: 'application/json' }
    if (opts.body) headers['Content-Type'] = 'application/json'
    var t = token()
    if (t && opts.auth !== false) headers.Authorization = 'Bearer ' + t
    var res = await fetch('/api' + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body
    })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    if (res.status === 204) return null
    return res.json()
  }

  function setText(sel, text) {
    var e = document.querySelector(sel)
    if (e && text !== undefined && text !== null) e.textContent = String(text)
  }
  function setHTML(sel, html) {
    var e = document.querySelector(sel)
    if (e) e.innerHTML = html
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }

  /* 接口拉回来的原始数据都存这里，按钮点击时按名字回查 id */
  var DATA = { books: [], grammar: [], courses: [], wordbooks: [], grammarBook: null }

  /* ① 侧栏用户：/api/auth/me */
  async function loadUser() {
    if (!token()) return
    try {
      var j = await api('/auth/me')
      var u = j.user || {}
      DATA.user = u
      setText('.side-nav__user-name', u.displayName || u.username || '—')
      setText('.profile-card__name', u.displayName || u.username || '—')
      setText('.profile-card__user', u.username || '')
      if (u.createdAt) {
        setText('.profile-card__meta', 'USER · ᠪᠠᠶᠢᠭᠤᠯᠤᠭᠰᠠᠨ ' + String(u.createdAt).slice(0, 10))
      }
      var ink = document.querySelector('.profile-card__avatar .auto-avatar__ink')
      if (ink) ink.textContent = String(u.displayName || u.username || 'U').slice(0, 1).toUpperCase()
    } catch (e) { /* 未登录 / 过期：保留样板占位 */ }
  }

  /* ② 公共资源汇总：/api/public/overview（与 HomeResources 同一个接口） */
  async function loadPublic() {
    try {
      var j = await api('/public/overview', { auth: false })
      if (!j) return
      var books = (j.books && j.books.total) || 0
      var grammar = (j.grammar && j.grammar.total) || 0
      var courses = (j.courses && j.courses.total) || 0
      setText('.hr__total', books + grammar + courses)
      var counts = document.querySelectorAll('.hr__count')
      var nums = [books, grammar, courses]
      for (var i = 0; i < counts.length && i < nums.length; i++) {
        var b = counts[i].querySelector('.hr__num')
        if (b) b.textContent = String(nums[i])
      }
      var latest = []
      ;['courses', 'books', 'grammar'].forEach(function (k) {
        var arr = (j[k] && j[k].latest) || []
        arr.slice(0, 1).forEach(function (it) {
          latest.push({
            kind: k,
            ref: it,
            name: k === 'courses' ? (it.titleMn || it.title || it.name || '') : (it.name || it.title || ''),
            meta: k === 'courses'
              ? ((it.lessonCount || 0) + ' 课 · ' + (it.wordCount || 0) + ' 词')
              : ((it.entryCount || 0) + ' 词')
          })
        })
      })
      var TAG = { courses: '课程', books: '词本', grammar: '语法册' }
      var ul = document.querySelector('.hr__list--inline')
      if (ul && latest.length) {
        ul.innerHTML = latest.slice(0, 3).map(function (r) {
          var tag = r.kind === 'courses' ? 'is-courses' : 'is-books'
          return '<li class="hr__item"><span class="hr__tag ' + tag + '">' + esc(TAG[r.kind] || r.kind) + '</span>' +
            '<button class="hr__name" type="button">' + esc(r.name) + '</button>' +
            '<span class="hr__meta">' + esc(r.meta) + '</span></li>'
        }).join('')
      }
    } catch (e) { /* 接口不可用：保留样板数字 */ }
  }

  /* ③ 今日统计 / 个人记录 / 错词数：/api/users/me/stats
     返回体是 { stats: {...}, recent: [...] } —— 数字都在 stats 里 */
  async function loadStats() {
    if (!token()) return
    try {
      var j = await api('/users/me/stats')
      var s = (j && j.stats) || {}
      var nums = document.querySelectorAll('.stat__num')
      if (nums[0]) nums[0].textContent = String(s.dailyNew || 0)
      if (nums[1]) nums[1].textContent = String(s.dailyReview || 0)
      if (nums[2]) nums[2].textContent = String(s.streak || 0)

      /* 个人记录四列：累计新增 / 词库词条 / 累计复习 / 学习天数 */
      var pv = document.querySelectorAll('.personal-lines .line__val')
      var pn = [s.totalNew || 0, s.entries || 0, s.totalReview || 0, s.studyDays || 0]
      for (var i = 0; i < pv.length && i < pn.length; i++) {
        pv[i].innerHTML = pn[i] + (i === 3 ? ' <span class="mn-run">ᠵᠦᠢᠯ</span>' : '')
      }

      /* 错词本 */
      var weak = document.querySelector('.weak-card__num')
      if (weak) weak.textContent = String(s.weakCount || 0)

      /* 今日记录：把占位文字换成真实数字 */
      var body = document.querySelector('.record-body')
      if (body) {
        var t = s.today
        if (t) {
          body.innerHTML =
            '<ul class="lines">' +
            '<li class="line"><span class="line__key"><span class="mn-run">ᠰᠢᠨ᠎ᠡ ᠦᠭᠡ</span></span><span class="line__val">' + (t.newCount || 0) + '</span></li>' +
            '<li class="line"><span class="line__key"><span class="mn-run">ᠳᠠᠪᠲᠠᠯᠲᠠ</span></span><span class="line__val">' + (t.reviewCount || 0) + '</span></li>' +
            '<li class="line"><span class="line__key"><span class="mn-run">ᠴᠠᠭ</span></span><span class="line__val">' + (t.minutes || 0) + ' 分</span></li>' +
            '</ul>'
        }
      }
    } catch (e) { /* 保留样板 */ }
  }

  /* ④ 单词本列表：/api/wordbooks */
  async function loadWordbooks() {
    if (!token()) return
    try {
      var j = await api('/wordbooks')
      var books = (j && j.items) || []
      DATA.wordbooks = books
      var ul = document.querySelector('#panel-5 .hr__list')
      if (ul && books.length) {
        ul.innerHTML = books.slice(0, 4).map(function (b) {
          return '<li class="hr__item"><span class="hr__tag is-books">词本</span>' +
            '<button class="hr__name" type="button">' + esc(b.name) + '</button>' +
            '<span class="hr__meta">' + esc(b.entryCount || 0) + ' 词</span></li>'
        }).join('')
      }
    } catch (e) { /* 保留样板 */ }
  }

  /* ⑤ 语法册：先拿册列表，再把内置册的真实条目铺进 P6 */
  async function loadGrammar() {
    if (!token()) return
    try {
      var cj = await api('/grammar/categories', { auth: false })
      DATA.cats = (cj && cj.items) || []
    } catch (e) { /* 分类拿不到就退回内置映射 */ }
    try {
      var j = await api('/grammar/books')
      var books = (j && j.items) || []
      DATA.grammarBooks = books
      if (!books.length) return
      var first = books.filter(function (b) { return b.isSystem })[0] || books[0]
      await loadGrammarBook(first.id)
    } catch (e) { /* 保留样板 */ }
  }

  /* ⑥ 公共资源面板三栏计数：/api/public/overview */
  async function loadResourcePills() {
    try {
      var j = await api('/public/overview', { auth: false })
      if (!j) return
      var pills = document.querySelectorAll('#panel-8 .scope-pill')
      var vals = [
        (j.books && j.books.total) || 0,
        (j.grammar && j.grammar.total) || 0,
        (j.courses && j.courses.total) || 0
      ]
      for (var i = 0; i < pills.length && i < vals.length; i++) {
        var first = pills[i].firstChild
        if (first && first.nodeType === 3) first.nodeValue = vals[i] + ' '
      }
    } catch (e) { /* 保留样板 */ }
  }

  /* ⑥b 公开的三类资源全量列表：P2 教材、P8 资源用它铺真实条目 */
  function resItemHtml(tag, label, name, meta) {
    return '<li class="hr__item"><span class="hr__tag ' + tag + '">' + esc(label) + '</span>' +
      '<button class="hr__name" type="button">' + esc(name) + '</button>' +
      '<span class="hr__meta">' + esc(meta || '') + '</span></li>'
  }

  function renderP2() {
    var ul = document.querySelector('#panel-2 .hr__list')
    if (!ul || !DATA.courses.length) return
    ul.innerHTML = DATA.courses.slice(0, 6).map(function (c) {
      return resItemHtml('is-courses', '课', c.titleMn || c.title || '',
        (c.lessonCount || 0) + ' 课 · ' + (c.wordCount || 0) + ' 词')
    }).join('')
  }

  function renderP8(kind) {
    var ul = document.querySelector('#panel-8 .hr__list')
    if (!ul) return
    var rows = []
    if (kind === 'all' || kind === 'books') {
      rows = rows.concat(DATA.books.map(function (b) {
        return resItemHtml('is-books', '词本', b.name || '', (b.entryCount || 0) + ' 词')
      }))
    }
    if (kind === 'all' || kind === 'grammar') {
      rows = rows.concat(DATA.grammar.map(function (g) {
        return resItemHtml('is-books', '语法册', g.name || '', (g.entryCount || 0) + ' 词')
      }))
    }
    if (kind === 'all' || kind === 'courses') {
      rows = rows.concat(DATA.courses.map(function (c) {
        return resItemHtml('is-courses', '课程', c.titleMn || c.title || '',
          (c.lessonCount || 0) + ' 课 · ' + (c.wordCount || 0) + ' 词')
      }))
    }
    ul.innerHTML = rows.length
      ? rows.slice(0, 10).join('')
      : '<li class="hr__item"><span class="hr__meta">这一类还没有公开内容</span></li>'
  }

  async function loadPublicLists() {
    try {
      var r = await Promise.all([
        api('/public/wordbooks', { auth: false }),
        api('/public/grammar', { auth: false }),
        api('/public/courses', { auth: false })
      ])
      DATA.books = (r[0] && r[0].items) || []
      DATA.grammar = (r[1] && r[1].items) || []
      DATA.courses = (r[2] && r[2].items) || []
      renderP2()
      renderP8('books')
    } catch (e) { /* 接口不可用：保留样板列表 */ }
  }

  /* ⑦ 支持信息：/api/support —— 字段是 info.note / info.intro */
  async function loadSupport() {
    try {
      var j = await api('/support', { auth: false })
      var info = (j && j.info) || {}
      var text = info.note || info.intro
      if (!text) return
      var host = document.querySelector('#panel-11 .set-card__note')
      if (!host) return
      var span = host.querySelector('.mn-run')
      if (span) span.textContent = text
      else host.textContent = text
    } catch (e) { /* 保留样板 */ }
  }

  /* ⑧ 反馈提交：/api/feedback */
  function bindFeedback() {
    var btn = document.querySelector('.fb__submit')
    if (!btn) return
    btn.addEventListener('click', async function () {
      var textarea = document.querySelector('.fb__text')
      var body = textarea ? textarea.value.trim() : ''
      if (!body) { if (textarea) textarea.focus(); return }
      if (!token()) { alert('请先登录'); return }
      if (body.length < 5) { alert('再多写两句具体情况'); if (textarea) textarea.focus(); return }
      btn.disabled = true
      try {
        await api('/feedback', {
          method: 'POST',
          body: JSON.stringify({ kind: 'other', title: body.slice(0, 60), body: body })
        })
        if (textarea) textarea.value = ''
        btn.textContent = 'ᠢᠳᠡᠭᠡᠭᠦᠯᠬᠦ ✓'
      } catch (e) {
        btn.textContent = 'ᠢᠳᠡᠭᠡᠭᠦᠯᠬᠦ ✗'
      } finally {
        setTimeout(function () { btn.textContent = 'ᠢᠳᠡᠭᠡᠭᠦᠯᠬᠦ'; btn.disabled = false }, 2000)
      }
    })
  }

  /* ⑨ 搜索：/api/words/search —— 范围/匹配方式也真的传给后端 */
  var searchScope = 'all'
  var searchMatch = 'fuzzy'
  var lastHits = []
  function renderHit(w, query) {
    setText('.bw-detail .detail__mn', w.headword || w.text || query)
    var body = document.querySelector('.bw-detail .detail__body')
    if (!body) return
    var rows = []
    if (w.phonetic) rows.push(['ᠳᠠᠪᠬᠤᠷᠢ', w.phonetic])
    if (w.cyrillic) rows.push(['ᠺᠢᠷᠢᠯ', w.cyrillic])
    if (w.pos) rows.push(['ᠦᠭᠡ ᠶᠢᠨ ᠲᠥᠷᠥᠯ', w.pos])
    rows.push(['ᠲᠠᠶᠢᠯᠪᠤᠷᠢ', w.meaning || w.translation || '—'])
    var ex = (w.examples || []).slice(0, 2).map(function (x) {
      return (x.mn || '') + (x.zh ? ' — ' + x.zh : '')
    })
    body.innerHTML = rows.map(function (r) {
      return '<div class="detail__line"><span class="detail__label">' + esc(r[0]) + '</span>：' + esc(r[1]) + '</div>'
    }).join('') + (ex.length ? '<div class="detail__line"><span class="detail__label">ᠵᠢᠱᠢᠶ᠎ᠡ</span>：' + esc(ex.join(' / ')) + '</div>' : '') +
      (lastHits.length > 1
        ? '<div class="bw-hits">' + lastHits.slice(0, 12).map(function (h, i) {
            return '<button type="button" class="bw-hit' + (h === w ? ' is-on' : '') + '" data-i="' + i + '">' +
              esc(h.headword || h.text || '') + '</button>'
          }).join('') + '</div>'
        : '')
  }
  async function runSearch(q) {
    if (!q) return
    if (!token()) { toast('先登录才能查词'); return }
    try {
      var url = '/words/search?q=' + encodeURIComponent(q) +
        '&scope=' + encodeURIComponent(searchScope) +
        '&match=' + encodeURIComponent(searchMatch) + '&limit=20'
      var j = await api(url)
      lastHits = (j && (j.items || j.results)) || []
      if (!lastHits.length) {
        setText('.bw-detail .detail__mn', q)
        var b = document.querySelector('.bw-detail .detail__body')
        if (b) b.innerHTML = '<div class="detail__line">没查到这个词，换个写法试试（西里尔 / 拉丁转写都行）。</div>'
        return
      }
      renderHit(lastHits[0], q)
    } catch (e) { toast('查词失败：' + e.message) }
  }
  function bindSearch() {
    var input = document.querySelector('#panel-3 .search-input')
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return
        runSearch(input.value.trim())
      })
    }
    var detail = document.querySelector('.bw-detail')
    if (detail) {
      detail.addEventListener('click', function (e) {
        var b = e.target.closest('.bw-hit')
        if (!b) return
        var w = lastHits[Number(b.getAttribute('data-i'))]
        if (w) renderHit(w, w.headword || '')
      })
    }
  }

  /* ⑩ 语言切换与主站同步（写同一个 localStorage，主站读得到） */
  function bindLocale() {
    document.querySelectorAll('.langsw__btn').forEach(function (b) {
      b.addEventListener('click', function () {
        var loc = b.getAttribute('data-set') || 'mn'
        try { localStorage.setItem('mw.locale', loc) } catch (e) {}
        /* 中/英文要回到原 SPA（原版式）；MN 留在本页。
           模板自己的点击处理会切汉字校对视图，我们不拦截 MN。 */
        if (loc === 'zh' || loc === 'en') {
          window.location.replace('/main')
        }
      })
    })
  }

  /* ============================================================
     ⑪ 按钮映射 —— 模板里每一个能点的东西，都接到真实功能上。
        规则：能站内做的直接调 API；SPA 里才有的整页功能就整页跳。
     ============================================================ */

  function toast(text, ms) {
    var el = document.getElementById('mnToast')
    if (!el) {
      el = document.createElement('div')
      el.id = 'mnToast'
      el.className = 'mn-toast'
      document.body.appendChild(el)
    }
    el.textContent = text
    el.classList.add('is-on')
    clearTimeout(toast._t)
    toast._t = setTimeout(function () { el.classList.remove('is-on') }, ms || 2400)
  }

  function modal(title, html) {
    var mask = document.getElementById('mnModal')
    if (!mask) {
      mask = document.createElement('div')
      mask.id = 'mnModal'
      mask.className = 'mn-modal'
      mask.innerHTML = '<div class="mn-modal__box" role="dialog" aria-modal="true">' +
        '<button class="mn-modal__x" type="button" aria-label="关闭">×</button>' +
        '<h3 class="mn-modal__title"></h3><div class="mn-modal__body"></div></div>'
      document.body.appendChild(mask)
      mask.addEventListener('click', function (e) {
        if (e.target === mask || e.target.closest('.mn-modal__x')) mask.classList.remove('is-on')
      })
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') mask.classList.remove('is-on')
      })
    }
    mask.querySelector('.mn-modal__title').textContent = title
    mask.querySelector('.mn-modal__body').innerHTML = html
    mask.classList.add('is-on')
  }

  function goPanel(n) {
    var b = document.querySelector('.side-nav__item[data-panel="' + n + '"]')
    if (b) b.click()
  }
  function go(path) { window.location.href = path }
  function norm(s) { return String(s || '').replace(/[\s\u202f\u00a0]/g, '').toLowerCase() }

  function pickFrom(list, name, fields) {
    var n = norm(name)
    if (!n) return null
    for (var i = 0; i < list.length; i++) {
      var it = list[i]
      for (var j = 0; j < fields.length; j++) {
        if (norm(it[fields[j]]) === n) return it
      }
    }
    return null
  }

  /* ── 词条卡片（P5 右侧 / 错词） ───────────────────────────── */
  function renderEntries(list) {
    var grid = document.querySelector('#panel-5 .entry-grid')
    if (!grid) return
    if (!list.length) {
      grid.innerHTML = '<div class="entry"><div class="entry__zh">这个词本还是空的</div></div>'
      return
    }
    grid.innerHTML = list.slice(0, 8).map(function (e) {
      var mn = e.text || e.headword || ''
      var zh = e.meaning || ''
      return '<div class="entry" title="' + esc(e.phonetic || '') + '">' +
        '<div class="entry__mn wcard__mn mn-fs-2">' + esc(mn) + '</div>' +
        '<div class="entry__zh">' + esc(zh) + '</div></div>'
    }).join('')
  }

  /* 词库面板是上下两段（词本 / 词条），词本多时词条会被推到折叠以下，
     载入后主动把它滚进视野，否则点了像没反应 */
  function revealEntries() {
    var grid = document.querySelector('#panel-5 .entry-grid')
    if (grid) setTimeout(function () { grid.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, 120)
  }

  async function openWordbook(id, name) {
    try {
      var j = await api('/wordbooks/' + id)
      var items = (j && j.entries) || []
      renderEntries(items)
      goPanel(5)
      revealEntries()
      toast('已打开《' + ((j.book && j.book.name) || name) + '》 ' + items.length + ' 词')
    } catch (e) { toast('打开词本失败：' + e.message) }
  }

  async function openWeak() {
    if (!token()) return toast('先登录才能看错词本')
    try {
      var j = await api('/study/weak')
      var items = (j && j.items) || []
      renderEntries(items)
      goPanel(5)
      revealEntries()
      toast('错词 ' + items.length + ' 个，已列在词库右侧')
    } catch (e) { toast('错词加载失败：' + e.message) }
  }

  /* ── 语法：真实条目 + 分类过滤 ─────────────────────────────── */
  var grammarEntries = []
  var grammarFilter = 'all'
  var grammarBookId = null
  /* 后端分类是单数（case / verb / pronoun / particle），界面写的是复数 EN */
  var CAT_FALLBACK = {
    ALL: 'all', SCRIPT: 'script', CASES: 'case', PRONOUNS: 'pronoun',
    VERBS: 'verb', SYNTAX: 'syntax', PARTICLES: 'particle'
  }
  function catIdFromLabel(en) {
    var cats = DATA.cats || []
    for (var i = 0; i < cats.length; i++) {
      if (String(cats[i].en || '').toUpperCase() === en) return cats[i].id
    }
    return CAT_FALLBACK[en] || 'all'
  }

  function grammarBodyHtml(e) {
    var out = []
    ;(e.body || []).forEach(function (p) { out.push('<p class="gr-item__note">' + esc(p) + '</p>') })
    ;(e.examples || []).slice(0, 3).forEach(function (x) {
      if (typeof x === 'string') out.push('<div class="gr-ex__mn mn-fs-2">' + esc(x) + '</div>')
      else if (x && (x.mn || x.zh)) out.push('<div class="gr-ex__mn mn-fs-2">' + esc(x.mn || '') + (x.zh ? ' — ' + esc(x.zh) : '') + '</div>')
    })
    return out.join('')
  }

  function renderGrammar() {
    var list = document.querySelector('#panel-6 .gr-list')
    if (!list) return
    var rows = grammarFilter === 'all'
      ? grammarEntries
      : grammarEntries.filter(function (e) { return e.category === grammarFilter })
    var n = document.querySelector('#panel-6 .gr-toolbar__n')
    if (n) n.innerHTML = rows.length + ' <span class="mn-run">ᠵᠦᠢᠯ</span>'
    var all = document.querySelector('#panel-6 .gr-cat__n')
    if (all) all.textContent = String(grammarEntries.length)
    if (!rows.length) {
      list.innerHTML = '<p class="panel__note">这一分类下还没有条目。</p>'
      return
    }
    list.innerHTML = rows.map(function (e) {
      return '<article class="gr-item" data-id="' + e.id + '"><header class="gr-item__head"><div>' +
        '<div class="gr-item__lead"><span class="gr-item__title">' + esc(e.title || '') + '</span></div>' +
        '<div class="gr-item__summary">' + esc(e.summary || '') + '</div></div>' +
        '<span class="gr-item__chev">›</span></header></article>'
    }).join('')
  }

  async function loadGrammarBook(id) {
    try {
      var j = await api('/grammar/books/' + id)
      grammarBookId = id
      grammarEntries = (j && j.entries) || []
      renderGrammar()
      var head = document.querySelector('#panel-6 .gr-head__lead')
      if (head && j.book) head.textContent = j.book.name + (j.book.description ? ' —— ' + j.book.description : '')
      return true
    } catch (e) { toast('语法册加载失败：' + e.message); return false }
  }

  /* ── 笔记本 ───────────────────────────────────────────────── */
  async function loadNotebooks() {
    if (!token()) return
    try {
      var j = await api('/notebooks')
      var items = (j && j.items) || []
      var host = document.querySelector('#panel-7')
      if (!host) return
      var ul = host.querySelector('.nb-list')
      if (!ul) {
        ul = document.createElement('ul')
        ul.className = 'hr__list nb-list'
        host.appendChild(ul)
      }
      ul.innerHTML = items.length
        ? items.slice(0, 6).map(function (nb) {
            return '<li class="hr__item"><span class="hr__tag is-books">' + (nb.kind === 'audio' ? '录音' : '笔记') + '</span>' +
              '<button class="hr__name nb-open" type="button" data-id="' + nb.id + '">' + esc(nb.title || '未命名') + '</button>' +
              '<span class="hr__meta">' + (nb.pageCount || 0) + ' 页</span></li>'
          }).join('')
        : '<li class="hr__item"><span class="hr__meta">还没有笔记本，点上面的「＋」建一个</span></li>'
    } catch (e) { /* 未登录/限额：保持静默 */ }
  }

  async function createNotebook() {
    if (!token()) return toast('先登录才能建笔记本')
    var title = window.prompt('笔记本名字', '新笔记本')
    if (title === null) return
    title = title.trim()
    if (!title) return
    try {
      await api('/notebooks', { method: 'POST', body: JSON.stringify({ title: title, kind: 'note' }) })
      await loadNotebooks()
      toast('已新建《' + title + '》')
    } catch (e) {
      toast(e.message === 'HTTP 403' ? '免费账号笔记本数量已到上限，升级后再建' : '新建失败：' + e.message)
    }
  }

  async function createWordbook() {
    if (!token()) return toast('先登录才能建词本')
    var name = window.prompt('词本名字', '新词本')
    if (name === null) return
    name = name.trim()
    if (!name) return
    try {
      await api('/wordbooks', { method: 'POST', body: JSON.stringify({ name: name }) })
      await loadWordbooks()
      toast('已新建词本《' + name + '》')
    } catch (e) { toast('新建失败：' + e.message) }
  }

  /* ── 识图（真调 /api/ocr） ────────────────────────────────── */
  function shrinkImage(file, maxSide) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader()
      fr.onerror = reject
      fr.onload = function () {
        var img = new Image()
        img.onerror = reject
        img.onload = function () {
          var scale = Math.min(1, maxSide / Math.max(img.width, img.height))
          var c = document.createElement('canvas')
          c.width = Math.round(img.width * scale)
          c.height = Math.round(img.height * scale)
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
          resolve(c.toDataURL('image/jpeg', 0.9))
        }
        img.src = fr.result
      }
      fr.readAsDataURL(file)
    })
  }

  function bindOcr() {
    var drop = document.querySelector('#panel-4 .ocr-drop')
    if (!drop) return
    var input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.style.display = 'none'
    document.body.appendChild(input)
    var label = drop.innerHTML
    drop.addEventListener('click', function () {
      if (!token()) return toast('先登录再用识图')
      input.click()
    })
    input.addEventListener('change', async function () {
      var f = input.files && input.files[0]
      if (!f) return
      drop.textContent = '识别中…'
      try {
        var dataUrl = await shrinkImage(f, 1600)
        var j = await api('/ocr', { method: 'POST', body: JSON.stringify({ images: [dataUrl], lang: 'mon' }) })
        var text = (((j && j.items) || [])[0] || {}).text || ''
        modal('识图结果', text
          ? '<pre class="mn-ocr">' + esc(text) + '</pre>'
          : '没识别出内容 —— 本机可能没装识别引擎，可以到主站的识图页用「切列 + 人工校对」。')
      } catch (e) {
        toast('识别失败：' + e.message)
      } finally {
        drop.innerHTML = label
        input.value = ''
      }
    })
  }

  /* ── 支持 / 个人资料 ──────────────────────────────────────── */
  async function openSupport() {
    try {
      var j = await api('/support', { auth: false })
      var info = (j && j.info) || {}
      var html = ''
      if (info.intro) html += '<p>' + esc(info.intro) + '</p>'
      if (info.note) html += '<p class="mn-modal__note">' + esc(info.note) + '</p>'
      var qrs = [['微信', info.wechatQr], ['支付宝', info.alipayQr]]
      qrs.forEach(function (q) {
        if (q[1]) html += '<div class="mn-qr"><img src="' + esc(q[1]) + '" alt="' + q[0] + '"><span>' + q[0] + '</span></div>'
      })
      if (info.link) {
        html += '<p><a href="' + esc(info.link) + '" target="_blank" rel="noopener">' +
          esc(info.linkLabel || info.link) + '</a></p>'
      }
      var thanks = (j && j.thanks) || []
      if (thanks.length) {
        html += '<p class="mn-modal__note">鸣谢：' + esc(thanks.slice(0, 8).map(function (t) {
          return t.name || t.displayName || ''
        }).join('、')) + '</p>'
      }
      modal('赞助 / 支持', html || '暂时没有填写支持信息。')
    } catch (e) { toast('支持信息加载失败') }
  }

  function openProfile() {
    var u = DATA.user
    if (!u) return toast('未登录')
    var rows = [
      ['昵称', u.displayName || u.username],
      ['账号', u.username],
      ['邮箱', u.email || '—'],
      ['简介', u.bio || '—'],
      ['注册', (u.createdAt || '').slice(0, 10)]
    ]
    modal('个人资料', rows.map(function (r) {
      return '<div class="mn-kv"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>'
    }).join('') + '<p class="mn-modal__note">要改资料、头像、密码，请到主站的设置页。</p>')
  }

  /* ── 娱乐：真电台 / 真 TV ────────────────────────────────── */
  var RADIO_MP3 = 'https://lhttp-hw.qtfm.cn/live/1882/64k.mp3'
  function playRadio(audio) {
    if (!audio) return
    if (audio.src !== RADIO_MP3) audio.src = RADIO_MP3
    audio.play().then(function () {
      toast('正在播放：内蒙古蒙语广播')
    }).catch(function (e) {
      toast('浏览器拦了自动播放，点一下播放器再试（' + e.name + '）')
    })
  }

  /* ── 皮肤 / 输入方向：本地真实生效并存住 ──────────────────── */
  function applySkin(name) {
    if (name) document.documentElement.dataset.skin = name.toLowerCase()
    else delete document.documentElement.dataset.skin
    try { localStorage.setItem('mw.mn.skin', name || '') } catch (e) {}
  }
  function restoreSkin() {
    var s = ''
    try { s = localStorage.getItem('mw.mn.skin') || '' } catch (e) {}
    if (s) applySkin(s)
  }

  function bindActions() {
    /* 顶栏 / 侧栏 */
    var logout = document.querySelector('.side-nav__tool--logout')
    if (logout) {
      logout.addEventListener('click', async function () {
        try { await api('/auth/logout', { method: 'POST' }) } catch (e) {}
        try {
          localStorage.removeItem('mw.token')
          localStorage.removeItem('mw.user')
        } catch (e) {}
        go('/login')
      })
    }
    var back = document.querySelector('.side-nav__back')
    if (back) back.addEventListener('click', function (e) {
      e.preventDefault()
      if (history.length > 1) history.back()
      else go('/')
    })
    var codeBtn = document.querySelector('.side-nav__code')
    if (codeBtn) codeBtn.addEventListener('click', function () {
      goPanel(13)
      var demo = document.querySelector('.dir-demo')
      if (demo) setTimeout(function () { demo.focus() }, 400)
    })
    var burger = document.querySelector('.m-bar__btn')
    var nav = document.querySelector('.side-nav')
    if (burger && nav) {
      burger.addEventListener('click', function () { nav.classList.toggle('is-open') })
      nav.addEventListener('click', function (e) {
        if (e.target.closest('.side-nav__item')) nav.classList.remove('is-open')
      })
    }

    /* P1 公共资源：三个计数 → 对应面板 */
    document.querySelectorAll('#panel-1 .hr__count').forEach(function (b, i) {
      b.addEventListener('click', function () { goPanel([5, 6, 2][i] || 5) })
    })
    var allBtn = document.querySelector('#panel-1 .hr__all')
    if (allBtn) allBtn.addEventListener('click', function () { goPanel(8) })

    /* P1 学习卡 / 错词卡 */
    var again = document.querySelector('#panel-1 .wordcard-line .panel__fs')
    if (again) again.addEventListener('click', function () { go('/study') })
    var weakBtn = document.querySelector('#panel-1 .weak-card__btns button')
    if (weakBtn) weakBtn.addEventListener('click', openWeak)

    /* P3 查词范围 / 匹配方式 */
    var rows = document.querySelectorAll('#panel-3 .scope-row')
    if (rows[0]) {
      var scopeMap = ['all', 'text', 'meaning', 'phrase', 'example']
      rows[0].querySelectorAll('.scope-pill').forEach(function (b, i) {
        b.dataset.scope = scopeMap[i] || 'all'
      })
      rows[0].addEventListener('click', function (e) {
        var b = e.target.closest('.scope-pill')
        if (b && b.dataset.scope) {
          searchScope = b.dataset.scope
          var q = document.querySelector('#panel-3 .search-input')
          if (q && q.value.trim()) runSearch(q.value.trim())
        }
      })
    }
    if (rows[1]) {
      rows[1].querySelectorAll('.scope-pill').forEach(function (b, i) {
        b.dataset.match = i === 0 ? 'fuzzy' : 'exact'
      })
      rows[1].addEventListener('click', function (e) {
        var b = e.target.closest('.scope-pill')
        if (b && b.dataset.match) {
          searchMatch = b.dataset.match
          var q = document.querySelector('#panel-3 .search-input')
          if (q && q.value.trim()) runSearch(q.value.trim())
        }
      })
    }

    /* P4 识图 */
    bindOcr()

    /* P5 新建词本（标题行里的「＋ 新建」） */
    var addBook = document.querySelector('#panel-5 .lib__books .panel__lead')
    if (addBook) {
      addBook.style.cursor = 'pointer'
      addBook.addEventListener('click', createWordbook)
    }

    /* P6 语法：分类 / 重置 / 收藏 / 条目展开 */
    var grNav = document.querySelector('#panel-6 .gr-cat-list')
    if (grNav) {
      grNav.addEventListener('click', function (e) {
        var b = e.target.closest('.gr-cat')
        if (!b) return
        var en = (b.textContent.match(/ALL|SCRIPT|CASES|PRONOUNS|VERBS|SYNTAX|PARTICLES/) || ['ALL'])[0]
        grammarFilter = catIdFromLabel(en)
        renderGrammar()
      })
    }
    var grList = document.querySelector('#panel-6 .gr-list')
    if (grList) {
      grList.addEventListener('click', function (e) {
        var item = e.target.closest('.gr-item')
        if (!item) return
        var open = item.classList.contains('is-open')
        grList.querySelectorAll('.gr-item.is-open').forEach(function (x) {
          x.classList.remove('is-open')
          var b = x.querySelector('.gr-item__body')
          if (b) b.remove()
        })
        if (open) return
        var entry = grammarEntries.filter(function (x) { return String(x.id) === item.dataset.id })[0]
        if (!entry) return
        var body = document.createElement('div')
        body.className = 'gr-item__body'
        body.innerHTML = grammarBodyHtml(entry)
        item.appendChild(body)
        item.classList.add('is-open')
      })
    }
    var grTool = document.querySelector('#panel-6 .gr-toolbar')
    if (grTool) {
      var reset = grTool.querySelector('.mini-btn:not(.mini-btn--fav)')
      if (reset) reset.addEventListener('click', function () {
        grammarFilter = 'all'
        document.querySelectorAll('#panel-6 .gr-cat').forEach(function (b) { b.classList.remove('is-on') })
        var first = document.querySelector('#panel-6 .gr-cat')
        if (first) first.classList.add('is-on')
        renderGrammar()
        loadGrammarBook(grammarBookId || 1)
      })
      var fav = grTool.querySelector('.mini-btn--fav')
      if (fav) fav.addEventListener('click', async function () {
        if (!token()) return toast('先登录才能收藏')
        if (!grammarBookId) return toast('还没有选中语法册')
        var on = fav.classList.toggle('is-on')
        try {
          await api('/public/grammar/' + grammarBookId + '/favorite', on
            ? { method: 'POST', body: JSON.stringify({}) }
            : { method: 'DELETE' })
          toast(on ? '已收藏这本语法册' : '已取消收藏')
        } catch (e) {
          fav.classList.toggle('is-on', !on)
          toast('收藏失败：' + e.message)
        }
      })
    }

    /* P7 新建笔记本 / 打开 */
    var nbNew = document.querySelector('#panel-7 .mini-btn--fav')
    if (nbNew) nbNew.addEventListener('click', createNotebook)
    var p7 = document.querySelector('#panel-7')
    if (p7) p7.addEventListener('click', function (e) {
      var b = e.target.closest('.nb-open')
      if (!b) return
      toast('笔记详情在主站的笔记本页里编辑')
      go('/main')
    })

    /* P8 三个分类 → 在资源面板里筛真实列表 */
    document.querySelectorAll('#panel-8 .scope-pill').forEach(function (b, i) {
      b.addEventListener('click', function () { renderP8(['books', 'grammar', 'courses'][i] || 'all') })
    })
    var p8all = document.querySelector('#panel-8 > .mini-btn')
    if (p8all) p8all.addEventListener('click', function () { renderP8('all') })

    /* P9 电台 / TV */
    var p9 = document.querySelector('#panel-9')
    if (p9) p9.addEventListener('click', function (e) {
      var b = e.target.closest('.hr__name')
      if (!b) return
      var isTv = !!b.closest('.ent__block').querySelector('.hr__tag.is-courses')
      if (isTv) {
        window.open('https://www.nmtv.cn/liveDetail?id=2315', '_blank', 'noopener')
      } else {
        playRadio(document.querySelector('#panel-9 .ent__audio'))
      }
    })

    /* P11 赞助 */
    var sup = document.querySelector('#panel-11 .set-card .panel__fs')
    if (sup) sup.addEventListener('click', openSupport)

    /* P12 资料卡 */
    var card = document.querySelector('#panel-12 .profile-card')
    if (card) {
      card.style.cursor = 'pointer'
      card.addEventListener('click', openProfile)
    }

    /* P13 皮肤 */
    var skins = document.querySelector('#panel-13 .skin-cards')
    if (skins) {
      skins.addEventListener('click', function (e) {
        var b = e.target.closest('.skin-card')
        if (!b) return
        applySkin(b.textContent.trim())
        toast('界面皮肤：' + b.textContent.trim())
      })
    }

    /* 任何「资源名」按钮：按名字回查 id 再打开 */
    document.addEventListener('click', function (e) {
      var b = e.target.closest('.hr__name')
      if (!b || b.closest('#panel-9')) return
      var name = b.textContent.trim()

      var wb = pickFrom(DATA.wordbooks, name, ['name'])
      if (wb) return openWordbook(wb.id, wb.name)

      var course = pickFrom(DATA.courses, name, ['title', 'titleMn', 'name'])
      if (course) {
        if (course.shareCode) window.open('/c/' + course.shareCode, '_blank', 'noopener')
        else toast('这门课还没有公开分享链接，先到主站发布')
        return
      }

      var book = pickFrom(DATA.books, name, ['name', 'publicTitle'])
      if (book) {
        if (book.shareCode) window.open('/s/' + book.shareCode, '_blank', 'noopener')
        else toast('这个词本还没有公开分享链接')
        return
      }

      var gr = pickFrom(DATA.grammar, name, ['name', 'publicTitle'])
      if (gr) {
        goPanel(6)
        loadGrammarBook(gr.id)
        return
      }
      toast('没有找到对应的资源：' + name)
    })
  }

  function init() {
    restoreSkin()
    bindActions()
    loadUser()
    loadPublic()
    loadStats()
    loadWordbooks()
    loadGrammar()
    loadResourcePills()
    loadPublicLists()
    loadSupport()
    loadNotebooks()
    bindFeedback()
    bindSearch()
    bindLocale()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()
