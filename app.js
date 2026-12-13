/* ============================================================
   个人 AI 学习教练 · 第二阶段：任务数据与 LocalStorage
   ------------------------------------------------------------
   为什么把脚本拆成 app.js：
   第一阶段的内联脚本只负责切页面；现在多了数据读写、表单校验和渲染，
   继续写在 index.html 里会让页面越来越难读，所以按 AGENTS.md 第 2 条拆出来。
   index.html 仍保留全部样式，断网时双击打开依然能看、能用。

   数据口径（与需求文档 v1.3 / 8.3 一致）：
   - 只用一个 key：learning_coach_data_v1，整体读写，方便第三阶段做导入导出；
   - 日历日一律用本地时区拼 YYYY-MM-DD，不用 toISOString()（凌晨会错一天）；
   - 时间戳用 ISO 8601（toISOString），它记录的是"时刻"，不受时区影响。
   ============================================================ */
(function () {
  'use strict';

  var KEY = 'learning_coach_data_v1';
  var DATA_VERSION = 1;

  var TYPE_LABELS = {
    new: '新知识',
    practice: '练习',
    review: '复习',
    mistake: '错题',
    weekly_review: '周复盘',
    buffer: '机动'
  };

  // 各科目换个图标，纯粹为了好认；匹配不到就用默认书本
  var SUBJECT_ICONS = [
    { keys: ['数学', '高数', '函数', '微积分'], icon: '📐', cls: 'math' },
    { keys: ['英语', '英文', '单词', '阅读'], icon: '📘', cls: 'en' },
    { keys: ['化学'], icon: '🧪', cls: 'chem' },
    { keys: ['物理'], icon: '🧲', cls: '' },
    { keys: ['计算机', '编程', 'C语言', 'Python'], icon: '💻', cls: '' },
    { keys: ['错题', '复盘'], icon: '📕', cls: '' }
  ];

  var storageState = 'ok';   // ok | corrupt | blocked
  var data = null;
  var editingId = null;      // 正在编辑的任务 id，空表示新增
  var logTaskId = null;      // 正在打卡的任务 id

  /* ---------------- 基础工具 ---------------- */
  function $(id) { return document.getElementById(id); }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function localDate(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function todayStr() { return localDate(new Date()); }

  function dateFromStr(s) {
    var p = String(s || '').split('-');
    if (p.length !== 3) return new Date();
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }

  function addDays(s, n) {
    var d = dateFromStr(s);
    d.setDate(d.getDate() + n);
    return localDate(d);
  }

  // 把 ISO 时间戳换算成"本地日历日"，用于判断任务是哪天完成的
  function localDateOfISO(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? '' : localDate(d);
  }

  function nowISO() { return new Date().toISOString(); }

  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function uid() {
    return 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function setText(id, v) {
    var el = $(id);
    if (el) el.textContent = v;
  }

  function setBar(id, percent) {
    var el = $(id);
    if (el) el.style.width = Math.max(0, Math.min(100, percent)) + '%';
  }

  function setStatusNote(id, v) {
    var el = $(id);
    if (el) el.textContent = v;
  }

  function showHint(text, ms) {
    var el = $('hint');
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(showHint.timer);
    showHint.timer = setTimeout(function () {
      el.classList.remove('show');
    }, ms || 2600);
  }

  /* ---------------- 数据层 ---------------- */
  function defaultProfile() {
    return {
      daily_available_minutes: 270,
      weekly_study_days: 6,
      goal: '人工智能专业 / 考研',
      base_tags: ['数学基础扎实', '英语四级', '编程入门', '机器学习兴趣', '自学能力强', '目标导向'],
      target_year: 2026
    };
  }

  function defaultData() {
    return {
      version: DATA_VERSION,
      profile: defaultProfile(),
      tasks: [],
      mistakes: [],
      study_logs: [],
      reviews: [],
      settings: { api_key: '', theme: 'purple' }
    };
  }

  // 逐字段补默认值：数据可能来自旧版本或被手动改过，缺字段不能直接报错
  function fixTask(t) {
    var src = t && typeof t === 'object' ? t : {};
    var validDate = /^\d{4}-\d{2}-\d{2}$/.test(String(src.date || ''));
    return {
      id: typeof src.id === 'string' && src.id ? src.id : uid(),
      title: typeof src.title === 'string' ? src.title : '',
      subject: typeof src.subject === 'string' ? src.subject : '',
      type: TYPE_LABELS[src.type] ? src.type : 'new',
      date: validDate ? src.date : todayStr(),
      estimated_minutes: Number(src.estimated_minutes) > 0 ? Math.round(Number(src.estimated_minutes)) : 30,
      status: ['pending', 'in_progress', 'completed', 'postponed', 'skipped'].indexOf(src.status) >= 0 ? src.status : 'pending',
      priority: ['high', 'normal', 'low'].indexOf(src.priority) >= 0 ? src.priority : 'normal',
      description: typeof src.description === 'string' ? src.description : '',
      completion_criteria: typeof src.completion_criteria === 'string' ? src.completion_criteria : '',
      actual_minutes: Number(src.actual_minutes) >= 0 ? Math.round(Number(src.actual_minutes)) : 0,
      difficulty_feedback: typeof src.difficulty_feedback === 'string' ? src.difficulty_feedback : '',
      feedback_note: typeof src.feedback_note === 'string' ? src.feedback_note : '',
      regenerate_count: Number(src.regenerate_count) || 0,
      feedback_at: typeof src.feedback_at === 'string' ? src.feedback_at : '',
      note: typeof src.note === 'string' ? src.note : '',
      created_at: typeof src.created_at === 'string' ? src.created_at : nowISO(),
      updated_at: typeof src.updated_at === 'string' ? src.updated_at : nowISO()
    };
  }

  function normalize(parsed) {
    var d = parsed && typeof parsed === 'object' ? parsed : {};
    d.version = DATA_VERSION;
    ['tasks', 'mistakes', 'study_logs', 'reviews'].forEach(function (k) {
      if (!Array.isArray(d[k])) d[k] = [];
    });
    if (!d.profile || typeof d.profile !== 'object') d.profile = defaultProfile();
    if (!d.settings || typeof d.settings !== 'object') d.settings = { api_key: '', theme: 'purple' };
    if (typeof d.settings.api_key !== 'string') d.settings.api_key = '';
    if (typeof d.settings.theme !== 'string' || !THEME_COLORS[d.settings.theme]) d.settings.theme = 'purple';
    if (typeof d.settings.pref_remind !== 'string') d.settings.pref_remind = '20:00';
    if (typeof d.settings.pref_review_day !== 'string') d.settings.pref_review_day = '周日';
    if (d.settings.api_test_result !== null && typeof d.settings.api_test_result !== 'object') d.settings.api_test_result = null;
    d.tasks = d.tasks.map(fixTask);
    d.mistakes = d.mistakes.map(fixMistake);
    return d;
  }

  // 迁移：把早期版本「分钟记在任务上」的数据补成学习日志，保证与 v1.3 汇总口径一致（幂等）
  function migrateStudyLogs() {
    var t = todayStr();
    data.tasks.forEach(function (task) {
      if (!(task.actual_minutes > 0)) return;
      var has = data.study_logs.some(function (l) { return l.task_id === task.id; });
      if (has) return;
      data.study_logs.push({
        id: 'mig-' + task.id,
        date: localDateOfISO(task.updated_at) || t,
        task_id: task.id,
        study_minutes: task.actual_minutes,
        completed: true,
        note: '历史打卡迁移'
      });
    });
  }

  function showStorageAlert(msg) {
    var host = $('today-alerts');
    if (!host) {
      host = document.createElement('div');
      host.id = 'today-alerts';
      var body = document.querySelector('#page-today .page-body');
      var section = document.querySelector('#page-today');
      if (body) body.insertBefore(host, body.firstChild);
      else if (section) section.appendChild(host);
      else return;
    }
    var box = document.createElement('div');
    box.className = 'storage-alert';
    box.textContent = msg;
    host.appendChild(box);
  }

  function loadData() {
    var raw = null;
    try {
      raw = localStorage.getItem(KEY);
    } catch (e) {
      // 隐私模式或浏览器禁用存储：页面照常能用，只是不落盘
      storageState = 'blocked';
      data = defaultData();
      showStorageAlert('当前浏览器禁止访问本地存储（可能是隐私模式或被安全软件拦截）。页面可以浏览，但新增任务和打卡不会保存。');
      return;
    }

    if (!raw) {
      data = defaultData();
      if (!persist(true)) { /* 首次写入失败时 persist 已给提示 */ }
      return;
    }

    var parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      storageState = 'corrupt';
      data = defaultData();
      showStorageAlert('本地数据无法解析（可能被手动修改或存储损坏）。为避免覆盖旧数据，本次不会写入任何内容，也不会自动清空；请先备份后再处理。');
      return;
    }

    if (!parsed || typeof parsed !== 'object') {
      storageState = 'corrupt';
      data = defaultData();
      showStorageAlert('本地数据格式不正确。为避免覆盖旧数据，本次暂停保存，请先备份后再处理。');
      return;
    }

    if (parsed.version !== DATA_VERSION) {
      storageState = 'corrupt';
      data = normalize(parsed);
      showStorageAlert('本地数据版本不一致（当前为 ' + escapeHtml(String(parsed.version)) + '，本页只支持版本 ' + DATA_VERSION + '）。为避免误写，已暂停保存，请先备份。');
      return;
    }

    data = normalize(parsed);
    migrateStudyLogs();
  }

  function persist(silent) {
    if (storageState !== 'ok') return false;
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      return true;
    } catch (e) {
      var name = e && e.name;
      if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') {
        // 容量满了其实还能删东西，所以不锁死写入，只提示
        showHint('保存失败：本地存储空间已满，请先删除一些旧任务再试。', 4200);
      } else {
        storageState = 'blocked';
        showHint('保存失败：浏览器可能禁用了本地存储（隐私模式），本次修改没有写入。', 4200);
      }
      return false;
    }
  }

  // 所有修改都走 commit：先备份，失败就回滚内存，避免界面和存储对不上
  function commit(mutator) {
    var backup = JSON.stringify(data);
    mutator();
    if (persist()) {
      renderAll();
      return true;
    }
    data = JSON.parse(backup);
    renderAll();
    return false;
  }

  /* ---------------- 查询 ---------------- */
  function getTask(id) {
    for (var i = 0; i < data.tasks.length; i++) {
      if (data.tasks[i].id === id) return data.tasks[i];
    }
    return null;
  }

  function isOverdue(t) {
    return t.date < todayStr() && (t.status === 'pending' || t.status === 'in_progress' || t.status === 'postponed');
  }

  function todayTasks() {
    var t = todayStr();
    return data.tasks.filter(function (x) { return x.date === t && x.status !== 'skipped'; });
  }

  function overdueTasks() {
    var t = todayStr();
    return data.tasks.filter(function (x) {
      return x.date < t && (x.status === 'pending' || x.status === 'in_progress' || x.status === 'postponed');
    });
  }

  function sortTasks(list) {
    return list.sort(function (a, b) {
      var da = a.status === 'completed' ? 1 : 0;
      var db = b.status === 'completed' ? 1 : 0;
      if (da !== db) return da - db;
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return String(a.created_at || '') < String(b.created_at || '') ? -1 : 1;
    });
  }

  function todayDoneMinutes() {
    var t = todayStr();
    return data.tasks.reduce(function (sum, x) {
      if (x.status !== 'completed' || !x.actual_minutes) return sum;
      // 今天计划的任务看 date；补做/顺延的任务看实际完成时间
      if (x.date === t || localDateOfISO(x.updated_at) === t) return sum + x.actual_minutes;
      return sum;
    }, 0);
  }

  function weekBounds() {
    var now = new Date();
    var monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    var sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    return { start: localDate(monday), end: localDate(sunday) };
  }

  function weekRate() {
    var b = weekBounds();
    var list = data.tasks.filter(function (x) {
      return x.date >= b.start && x.date <= b.end && x.status !== 'skipped';
    });
    if (!list.length) return 0;
    var done = list.filter(function (x) { return x.status === 'completed'; }).length;
    return Math.round((done / list.length) * 100);
  }

  function streakInfo() {
    var set = {};
    data.tasks.forEach(function (x) {
      if (x.status === 'completed') {
        var d = localDateOfISO(x.updated_at) || x.date;
        set[d] = true;
      }
    });
    var t = todayStr();
    var cur = t;
    if (!set[cur]) {
      cur = addDays(t, -1);
      if (!set[cur]) return { days: 0, ongoing: false };
    }
    var days = 0;
    while (set[cur]) {
      days += 1;
      cur = addDays(cur, -1);
    }
    return { days: days, ongoing: !!set[t] };
  }

  function subjectMeta(subject) {
    var s = String(subject || '');
    for (var i = 0; i < SUBJECT_ICONS.length; i++) {
      for (var j = 0; j < SUBJECT_ICONS[i].keys.length; j++) {
        if (s.indexOf(SUBJECT_ICONS[i].keys[j]) >= 0) return SUBJECT_ICONS[i];
      }
    }
    return { icon: '📚', cls: '' };
  }

  /* ---------------- 渲染 ---------------- */
  function renderTaskList() {
    var host = $('task-list');
    if (!host) return;

    var list = sortTasks(overdueTasks().concat(todayTasks()));
    var todays = todayTasks();
    setText('task-count', todays.length + ' 项任务');

    if (!list.length) {
      host.innerHTML = '<div class="task-empty"><b>今天还没有任务</b>点右上角「＋ 新增任务」手动添加，或点「📋 粘贴导入」把 AI 生成的任务粘贴进来。</div>';
      return;
    }

    host.innerHTML = list.map(taskCardHtml).join('');
  }

  function taskCardHtml(t) {
    var meta = subjectMeta(t.subject);
    var done = t.status === 'completed';
    var chips = ['<span class="chip">' + escapeHtml(t.subject || '未分类') + '</span>'];
    chips.push('<span class="chip gray">' + TYPE_LABELS[t.type] + '</span>');
    if (t.priority === 'high') chips.push('<span class="chip pink">重要</span>');
    if (isOverdue(t)) chips.push('<span class="chip task-overdue">已逾期</span>');
    if (t.status === 'in_progress') chips.push('<span class="chip blue">进行中</span>');
    if (done) chips.push('<span class="chip green">已完成</span>');

    var html = '';
    html += '<div class="task' + (done ? ' is-done' : '') + '">';
    html += '<div class="task-ico ' + meta.cls + '">' + meta.icon + '</div>';
    html += '<div class="task-main">';
    html += '<h3 class="task-title">' + escapeHtml(t.title) + '</h3>';
    if (t.note) html += '<p class="task-sub">' + escapeHtml(t.note) + '</p>';
    html += '<div class="task-meta">' + chips.join('') +
      '<span class="task-time">⏱ 预计 ' + t.estimated_minutes + ' 分钟</span>' +
      '<span class="task-time">📅 ' + escapeHtml(t.date.slice(5)) + '</span>' +
      (done && t.actual_minutes ? '<span class="task-time">实际 ' + t.actual_minutes + ' 分钟</span>' : '') +
      '</div>';
    html += '<div class="task-ops">' + taskOpsHtml(t) + '</div>';
    html += '</div>';
    html += '</div>';
    return html;
  }

  function opBtn(t, act, label, cls) {
    return '<button type="button" class="op ' + (cls || '') + '" data-act="' + act +
      '" data-id="' + escapeHtml(t.id) + '">' + label + '</button>';
  }

  function taskOpsHtml(t) {
    if (t.status === 'completed') {
      return opBtn(t, 'reopen', '重新打开', '') + opBtn(t, 'del', '删除', 'danger');
    }
    var ops = '';
    if (t.status === 'pending' || t.status === 'postponed') ops += opBtn(t, 'start', '开始学习', '');
    ops += opBtn(t, 'done', '完成打卡', 'done');
    if (isOverdue(t)) ops += opBtn(t, 'today', '顺延今天', '');
    ops += opBtn(t, 'edit', '编辑', '');
    ops += opBtn(t, 'del', '删除', 'danger');
    return ops;
  }

  function renderTodayStats() {
    var todays = todayTasks();
    var doneCount = todays.filter(function (x) { return x.status === 'completed'; }).length;
    var total = todays.length;

    setText('stat-note-tasks', total === 0 ? '还没有任务，先加一条吧' : (doneCount === total ? '今天的任务全部完成，太棒了！' : '保持专注，继续加油！'));
    setBar('bar-tasks', total ? (doneCount / total) * 100 : 0);
    var tasksEl = $('stat-tasks');
    if (tasksEl) tasksEl.innerHTML = doneCount + '<span class="unit">/' + total + '</span>';

    var minutes = todayDoneMinutes();
    setBar('bar-minutes', Math.min(100, (minutes / 180) * 100));
    setText('stat-note-minutes', minutes ? '今天已完成任务的实际时长' : '完成打卡后这里会显示时长');
    var minEl = $('stat-minutes');
    if (minEl) minEl.innerHTML = (minutes / 60).toFixed(1) + '<span class="unit">小时</span>';

    var mistakes = data.mistakes.length;
    setBar('bar-mistakes', Math.min(100, mistakes * 8));
    setText('stat-note-mistakes', mistakes ? '第三阶段会接入复习计划' : '错题本将在第三阶段接入');
    var misEl = $('stat-mistakes');
    if (misEl) misEl.innerHTML = mistakes + '<span class="unit">题</span>';

    var rate = weekRate();
    setBar('bar-week', rate);
    setText('stat-note-week', '本周任务完成率');
    var weekEl = $('stat-week');
    if (weekEl) weekEl.innerHTML = rate + '<span class="unit">%</span>';

    var streak = streakInfo();
    var streakEl = $('streak-num');
    if (streakEl) streakEl.innerHTML = streak.days + ' <span class="unit">天</span>';
    var chip = $('chip-streak');
    if (chip) chip.textContent = '💜 连续打卡 ' + streak.days + ' 天';
  }

  function renderMineToday() {
    var host = $('mine-today-list');
    if (!host) return;
    var list = todayTasks().slice(0, 6);
    if (!list.length) {
      host.innerHTML = '<p class="task-note">今天还没有计划任务；在「今日」页添加后会同步到这里。</p>';
      return;
    }
    host.innerHTML = list.map(function (x) {
      return '<div class="pl-item"><span class="pl-ok' + (x.status === 'completed' ? ' on' : '') + '">' +
        (x.status === 'completed' ? '✓' : '○') + '</span>' + escapeHtml(x.title) +
        '<span class="pl-time">' + x.estimated_minutes + ' min</span></div>';
    }).join('');
  }

  /* ---------------- 我的页：资料 / 徽章 / 时间线 ---------------- */
  function completedTasks() {
    return data.tasks.filter(function (x) { return x.status === 'completed'; });
  }

  function weekStudyMinutes() {
    var b = weekBounds();
    return completedTasks().reduce(function (sum, x) {
      var d = localDateOfISO(x.updated_at) || x.date;
      if (d >= b.start && d <= b.end) return sum + (x.actual_minutes || 0);
      return sum;
    }, 0);
  }

  function monthStudyDays() {
    var now = new Date();
    var prefix = now.getFullYear() + '-' + pad2(now.getMonth() + 1);
    var set = {};
    completedTasks().forEach(function (x) {
      var d = localDateOfISO(x.updated_at) || x.date;
      if (d.indexOf(prefix) === 0) set[d] = true;
    });
    return Object.keys(set).length;
  }

  // 目标可能写成"人工智能专业 / 考研"，卡片只显示 '/' 前面那一段
  function goalMainText(goal) {
    return String(goal || '').split('/')[0].replace(/／/g, '').trim() || String(goal || '');
  }

  function renderProfile() {
    var p = data.profile || {};
    var goal = String(p.goal || '人工智能专业 / 考研');
    var main = goalMainText(goal);
    var dailyMinutes = Number(p.daily_available_minutes) || 0;
    var weekDays = Number(p.weekly_study_days) || 0;
    var rate = weekRate();

    setText('mine-goal', main);
    setBar('mine-bar-goal', rate);
    setText('mine-goal-foot', '本周完成 ' + rate + '%');

    var dailyEl = $('mine-daily');
    if (dailyEl) dailyEl.textContent = '约 ' + (dailyMinutes / 60).toFixed(1).replace(/\.0$/, '') + ' 小时';
    setBar('mine-bar-daily', (dailyMinutes / 480) * 100);
    setText('mine-daily-foot', '本周已学 ' + (weekStudyMinutes() / 60).toFixed(1) + ' 小时');

    var wdEl = $('mine-weekdays');
    if (wdEl) wdEl.textContent = '约 ' + weekDays + ' 天';
    setBar('mine-bar-weekdays', (weekDays / 7) * 100);
    setText('mine-month-foot', '本月累计 ' + monthStudyDays() + ' 天');

    setText('mine-psub', '电子信息类 · 大一 · 🎓 目标：' + goal);
    setText('mine-ky-year', String(Number(p.target_year) || 2026));
    setText('mine-ky-goal', main);

    var tags = Array.isArray(p.base_tags) ? p.base_tags : [];
    var tagsHost = $('mine-tags');
    if (tagsHost) {
      tagsHost.innerHTML = tags.length
        ? tags.map(function (t, i) {
            return '<span class="chip ' + ['', 'green', 'blue', 'pink'][i % 4] + '">' + escapeHtml(t) + '</span>';
          }).join('')
        : '<span class="task-note">还没有标签，点「编辑资料」添加。</span>';
    }
  }

  function renderBadges() {
    var streak = streakInfo().days;
    var b1 = $('badge-streak');
    if (b1) {
      b1.classList.toggle('locked', streak < 7);
      setText('badge-streak-note', streak >= 7 ? '已获得 · 已连续 ' + streak + ' 天' : '还差 ' + Math.max(0, 7 - streak) + ' 天');
    }

    var week = weekBounds();
    var weeklyDone = completedTasks().some(function (x) {
      var d = localDateOfISO(x.updated_at) || x.date;
      return x.type === 'weekly_review' && d >= week.start && d <= week.end;
    });
    var b3 = $('badge-review');
    if (b3) {
      b3.classList.toggle('locked', !weeklyDone);
      setText('badge-review-note', weeklyDone ? '已获得 · 本周已复盘' : '还差一次周复盘任务');
    }
    // 「错题清零」「早起学习」本阶段还没有数据来源，保持压暗并在小字里说明
  }

  function renderTimeline() {
    var host = $('mine-timeline');
    if (!host) return;
    var list = completedTasks().slice().sort(function (a, b) {
      return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
    }).slice(0, 5);
    if (!list.length) {
      host.innerHTML = '<p class="task-note">还没有完成记录：在「今日」完成第一个任务后，这里会自动出现你的学习时间线。</p>';
      return;
    }
    host.innerHTML = list.map(function (t) {
      var d = localDateOfISO(t.updated_at) || t.date;
      return '<div class="tl-item"><span class="tl-date">' + escapeHtml(d.replace(/-/g, '.')) + '</span>' +
        '<span class="tl-text"><b>' + escapeHtml(t.title) + '</b> · ' +
        escapeHtml(t.subject || '未分类') + ' · ' + (t.actual_minutes || 0) + ' 分钟</span></div>';
    }).join('');
  }

  function renderAll() {
    renderTaskList();
    renderTodayStats();
    renderMineToday();
    renderProfile();
    renderBadges();
    renderTimeline();
    renderMistakes();
    renderPlan();
    renderReviewWeek();
    renderReviewSummary();
    renderReviewSide();
    renderReviewNotes();
    renderApiState();
    renderAiGate();
    renderCalendar();
    renderSettingsPrefs();
  }

  /* ---------------- 任务操作 ---------------- */
  function handleTaskAction(act, id) {
    var t = getTask(id);
    if (!t) return;

    if (act === 'start') {
      if (commit(function () { t.status = 'in_progress'; t.updated_at = nowISO(); })) {
        showHint('已开始：' + t.title);
      }
      return;
    }

    if (act === 'done') {
      openLogModal(t);
      return;
    }

    if (act === 'reopen') {
      if (commit(function () { t.status = 'pending'; t.updated_at = nowISO(); })) {
        showHint('已重新打开任务');
      }
      return;
    }

    if (act === 'today') {
      if (commit(function () {
        t.date = todayStr();
        t.status = 'pending';
        t.updated_at = nowISO();
      })) {
        showHint('已顺延到今天');
      }
      return;
    }

    if (act === 'edit') {
      openTaskModal(t);
      return;
    }

    if (act === 'del') {
      if (!window.confirm('确定删除任务「' + t.title + '」吗？删除后无法恢复。')) return;
      if (commit(function () {
        data.tasks = data.tasks.filter(function (x) { return x.id !== id; });
        // 任务删除时一并删除它的学习日志，避免历史日志虚增统计
        data.study_logs = data.study_logs.filter(function (l) { return l.task_id !== id; });
      })) {
        showHint('已删除任务');
      }
    }
  }

  /* ---------------- 任务表单 ---------------- */
  function openTaskModal(task) {
    editingId = task ? task.id : null;
    setText('task-modal-title', task ? '✎ 编辑任务' : '＋ 新增任务');
    $('f-title').value = task ? task.title : '';
    $('f-subject').value = task ? task.subject : '';
    $('f-type').value = task ? task.type : 'new';
    $('f-minutes').value = task ? task.estimated_minutes : 30;
    $('f-date').value = task ? task.date : todayStr();
    $('f-priority').value = task ? task.priority : 'normal';
    $('f-note').value = task ? task.note : '';
    $('f-error').textContent = '';
    openModal('modal-task');
    setTimeout(function () {
      var el = $('f-title');
      if (el) el.focus();
    }, 60);
  }

  function saveTask() {
    var title = $('f-title').value.trim();
    var minutes = parseInt($('f-minutes').value, 10);
    var date = $('f-date').value;
    var error = '';

    if (!title) error = '请填写任务标题。';
    else if (title.length > 60) error = '标题最多 60 个字。';
    else if (!minutes || minutes < 1 || minutes > 600) error = '预计时长请填 1-600 之间的整数分钟。';
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) error = '请选择计划日期。';

    if (error) {
      $('f-error').textContent = error;
      return;
    }

    var payload = {
      title: title,
      subject: $('f-subject').value.trim(),
      type: $('f-type').value,
      estimated_minutes: minutes,
      date: date,
      priority: $('f-priority').value,
      note: $('f-note').value.trim()
    };

    var isEdit = !!editingId;
    var ok = commit(function () {
      if (isEdit) {
        var t = getTask(editingId);
        if (!t) return;
        Object.keys(payload).forEach(function (k) { t[k] = payload[k]; });
        t.updated_at = nowISO();
      } else {
        data.tasks.push(fixTask(Object.assign({
          id: uid(),
          status: 'pending',
          actual_minutes: 0,
          created_at: nowISO(),
          updated_at: nowISO()
        }, payload)));
      }
    });

    if (!ok) {
      $('f-error').textContent = '保存失败：本地存储不可用，请检查浏览器设置后重试。';
      return;
    }

    closeModals();
    showHint(isEdit ? '任务已更新' : '任务已添加');
    editingId = null;
  }

  /* ---------------- 打卡表单 ---------------- */
  // 打卡弹窗的难度反馈选择：点击 chip 记录选择，保存打卡时写入任务（v1.3 difficulty_feedback 字段）
  var logDiff = '';
  var DIFF_IDS = ['diff-hard', 'diff-just', 'diff-easy', 'diff-time'];

  function openLogModal(t) {
    logTaskId = t.id;
    setText('log-task-name', t.title + ' · 预计 ' + t.estimated_minutes + ' 分钟');
    $('f-actual').value = t.actual_minutes || t.estimated_minutes;
    $('f-log-note').value = '';
    $('f-log-error').textContent = '';
    // 每次打开弹窗重置难度选择，避免上次的选择被误存到这次打卡
    logDiff = '';
    DIFF_IDS.forEach(function (id) { var x = $(id); if (x) x.classList.remove('active'); });
    openModal('modal-log');
    setTimeout(function () {
      var el = $('f-actual');
      if (el) el.focus();
    }, 60);
  }

  function saveLog() {
    var t = getTask(logTaskId);
    if (!t) return;

    var minutes = parseInt($('f-actual').value, 10);
    if (!minutes || minutes < 1 || minutes > 1440) {
      $('f-log-error').textContent = '实际学习分钟请填 1-1440 之间的整数。';
      return;
    }

    var note = $('f-log-note').value.trim();
    var ok = commit(function () {
      t.status = 'completed';
      if (note) t.note = (t.note ? t.note + '；' : '') + note;
      t.updated_at = nowISO();
      // 选了难度才覆盖，没选保持上次的反馈，避免重复打卡时误清空
      if (logDiff) t.difficulty_feedback = logDiff;
      // 每次打卡写一条学习日志，任务时长 = 该任务全部日志之和（v1.3 §8.5 汇总口径）
      data.study_logs.push({
        id: nowISO() + '-' + t.id,
        date: todayStr(),
        task_id: t.id,
        study_minutes: minutes,
        completed: true,
        note: note
      });
      t.actual_minutes = data.study_logs.filter(function (l) { return l.task_id === t.id; }).reduce(function (s, l) { return s + (l.study_minutes || 0); }, 0);
    });

    if (!ok) {
      $('f-log-error').textContent = '保存失败：本地存储不可用，请检查浏览器设置。';
      return;
    }

    closeModals();
    showHint('打卡完成，+ ' + minutes + ' 分钟');
    logTaskId = null;
  }

  /* ---------------- 学习资料表单 ---------------- */
  function openProfileModal() {
    var p = data.profile || {};
    $('f-goal').value = p.goal || '';
    $('f-target-year').value = p.target_year || 2026;
    $('f-daily-hours').value = ((Number(p.daily_available_minutes) || 270) / 60).toFixed(1).replace(/\.0$/, '');
    $('f-week-days').value = p.weekly_study_days || 6;
    $('f-tags').value = Array.isArray(p.base_tags) ? p.base_tags.join('，') : '';
    $('f-profile-error').textContent = '';
    openModal('modal-profile');
  }

  function saveProfile() {
    var goal = $('f-goal').value.trim();
    var year = parseInt($('f-target-year').value, 10);
    var hours = parseFloat($('f-daily-hours').value);
    var weekDays = parseInt($('f-week-days').value, 10);
    var tags = $('f-tags').value.split(/[，,、\s]+/).filter(Boolean).slice(0, 8);
    var error = '';

    if (!goal) error = '请填写学习目标。';
    else if (goal.length > 40) error = '学习目标最多 40 个字。';
    else if (!year || year < 2020 || year > 2100) error = '目标年份请填 2020-2100。';
    else if (!hours || hours < 0.5 || hours > 16) error = '每日可学时请填 0.5-16 小时。';
    else if (!weekDays || weekDays < 1 || weekDays > 7) error = '每周学习天数请填 1-7。';

    if (error) {
      $('f-profile-error').textContent = error;
      return;
    }

    var ok = commit(function () {
      data.profile.goal = goal;
      data.profile.target_year = year;
      data.profile.daily_available_minutes = Math.round(hours * 60);
      data.profile.weekly_study_days = weekDays;
      data.profile.base_tags = tags;
    });

    if (!ok) {
      $('f-profile-error').textContent = '保存失败：本地存储不可用，请检查浏览器设置。';
      return;
    }

    closeModals();
    showHint('学习资料已更新');
  }

  /* ---------------- 剪贴板桥接：粘贴导入 + 复制反馈 ---------------- */
  var pendingImport = [];

  // 去掉 ``` 代码块外壳；没有代码块就用原文，不动内容
  function stripCodeFences(text) {
    var blocks = [];
    var re = /```[a-zA-Z]*\s*([\s\S]*?)```/g;
    var m;
    while ((m = re.exec(text))) blocks.push(m[1]);
    return blocks.length ? blocks.join('\n') : text;
  }

  // 容错：JSON 里多余的尾逗号很常见，先去掉再解析
  function fixTrailingCommas(s) {
    return s.replace(/,\s*([}\]])/g, '$1');
  }

  function parseJsonCandidates(text) {
    var src = stripCodeFences(text);
    var candidates = [src];
    // 兼容"前面有说明文字"的情况：从第一个 { 或 [ 截到最后一个 } 或 ]
    var first = src.indexOf('{');
    var firstBracket = src.indexOf('[');
    if (firstBracket !== -1 && (first === -1 || firstBracket < first)) first = firstBracket;
    if (first !== -1) {
      var open = src.charAt(first);
      var close = open === '{' ? '}' : ']';
      var last = src.lastIndexOf(close);
      if (last > first) candidates.push(src.slice(first, last + 1));
    }
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i].trim();
      if (!c) continue;
      try { return { ok: true, value: JSON.parse(c) }; }
      catch (e1) {
        try { return { ok: true, value: JSON.parse(fixTrailingCommas(c)) }; }
        catch (e2) { /* 继续试下一个候选片段 */ }
      }
    }
    var reason = '';
    try { JSON.parse(fixTrailingCommas(src)); } catch (e) { reason = String(e.message || e); }
    return { ok: false, reason: reason };
  }

  // 把解析出的 JSON 转成任务数组：支持 {tasks:[...]}、纯数组、单条任务对象
  function tasksFromJson(value) {
    var list = Array.isArray(value) ? value : (value && Array.isArray(value.tasks) ? value.tasks : null);
    if (!list && value && typeof value === 'object' && typeof (value.title || value.task) === 'string') list = [value];
    if (!list) return null;
    var out = [];
    list.forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      // 兼容 title/task/name 三种常见字段名
      var t = fixTask({
        id: raw.id,
        title: raw.title || raw.task || raw.name || '',
        subject: raw.subject || raw.sub || '',
        type: raw.type,
        date: raw.date || raw.day,
        estimated_minutes: raw.estimated_minutes || raw.estimatedMinutes || raw.minutes || raw.duration_minutes,
        status: raw.status,
        priority: raw.priority,
        note: raw.note || raw.description || ''
      });
      if (t.title) out.push(t);
    });
    return out;
  }

  // 纯文本任务清单：每行一个任务，支持 "- 复习函数 45 分钟" 这类写法
  function tasksFromText(text) {
    var lines = String(text).split(/\r?\n/);
    var out = [];
    lines.forEach(function (line) {
      line = line.replace(/^\s*[-*•·]+\s*/, '').replace(/^\s*\d+[.、)]\s*/, '').trim();
      if (!line) return;
      var minutes = 30;
      var m = line.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min(?:utes)?)/i);
      if (m) minutes = Math.round(parseFloat(m[1]));
      else {
        m = line.match(/(\d+(?:\.\d+)?)\s*(?:小时|h|hrs?)/i);
        if (m) minutes = Math.round(parseFloat(m[1]) * 60);
      }
      var title = line.replace(/(\d+(?:\.\d+)?)\s*(?:分钟|min(?:utes)?|小时|h|hrs?)/gi, '').trim();
      if (!title) return;
      out.push(fixTask({ title: title, estimated_minutes: minutes, status: 'pending', date: todayStr() }));
    });
    return out;
  }

  // 总入口：先试 JSON（含代码块/尾逗号/多余文字），再试纯文本清单；失败保留原文和原因
  function parsePasted(text) {
    var src = String(text || '').trim();
    if (!src) return { ok: false, reason: '内容为空：请先粘贴 AI 输出的任务 JSON 或任务清单。' };

    var json = parseJsonCandidates(src);
    if (json.ok) {
      var tasks = tasksFromJson(json.value);
      if (tasks === null) return { ok: false, reason: '内容解析成了 JSON，但找不到 tasks 数组，也没有单条任务对象。请让 AI 按 {"tasks": [...]} 的格式输出。' };
      if (!tasks.length) return { ok: false, reason: 'JSON 里的 tasks 是空的，或每条任务都缺少标题（title）。' };
      return { ok: true, tasks: tasks, fromJson: true };
    }

    var textTasks = tasksFromText(src);
    if (textTasks.length) return { ok: true, tasks: textTasks, fromJson: false };
    return { ok: false, reason: '既不是可用的 JSON，也没识别出任务清单。JSON 解析报错：' + (json.reason || '未知') + '。原文已保留在左侧输入框，可直接复制后让 AI 按示例格式重新输出。' };
  }

  function updatePasteCount() {
    var el = $('paste-area-text');
    var count = $('paste-count');
    if (count) count.textContent = (el ? el.value.length : 0) + ' 字符';
  }

  function openPasteModal() {
    var preview = $('paste-preview');
    var errorBox = $('paste-error');
    if (preview) preview.style.display = 'none';
    if (errorBox) errorBox.style.display = 'none';
    pendingImport = [];
    updatePasteCount();
    openModal('modal-paste');
  }

  function parsePaste() {
    var el = $('paste-area-text');
    var preview = $('paste-preview');
    var errorBox = $('paste-error');
    if (!el) return;

    if (preview) preview.style.display = 'none';
    if (errorBox) errorBox.style.display = 'none';

    var result = parsePasted(el.value);
    if (!result.ok) {
      pendingImport = [];
      if (errorBox) errorBox.style.display = 'block';
      var msg = $('paste-error-msg');
      if (msg) msg.textContent = result.reason;
      return;
    }

    pendingImport = result.tasks;
    if (preview) preview.style.display = 'block';
    var head = $('paste-preview-head');
    if (head) {
      head.innerHTML = '<span class="chip green">✓ 解析成功！发现 ' + result.tasks.length + ' 个任务</span>' +
        '<span class="muted">共 ' + result.tasks.reduce(function (s, t) { return s + t.estimated_minutes; }, 0) + ' 分钟</span>';
    }
    var list = $('paste-preview-list');
    if (list) {
      var colors = ['purple', 'green', 'blue'];
      list.innerHTML = result.tasks.slice(0, 8).map(function (t, i) {
        var meta = subjectMeta(t.subject);
        return '<div class="ptask ' + colors[i % 3] + '">' +
          '<span class="ptask-ico">' + meta.icon + '</span>' +
          '<div class="ptask-main">' +
          '<div class="ptask-title">' + escapeHtml(t.subject || '未分类') + '</div>' +
          '<div class="ptask-sub">' + escapeHtml(t.title) + '</div>' +
          '</div>' +
          '<div class="ptask-side"><span class="chip">' + (t.priority === 'high' ? '高优先级' : '中优先级') + '</span><b>' + t.estimated_minutes + ' 分钟</b></div>' +
          '</div>';
      }).join('') + (result.tasks.length > 8 ? '<p class="task-note">还有 ' + (result.tasks.length - 8) + ' 个任务，导入后可在「今日」查看。</p>' : '');
    }
    showHint('解析成功，点「确认导入」写入本地');
  }

  function confirmImport() {
    if (!pendingImport.length) return;
    var n = pendingImport.length;
    var ok = commit(function () {
      pendingImport.forEach(function (t) { data.tasks.push(t); });
    });
    if (!ok) {
      showHint('导入失败：本地存储不可用。', 4200);
      return;
    }
    pendingImport = [];
    closeModals();
    showHint('已导入 ' + n + ' 个任务；日期是今天的会出现在「今日」');
  }

  function copyRaw() {
    var el = $('paste-area-text');
    copyText(el ? el.value : '');
  }

  // 生成一段可直接粘贴给 AI 的反馈文本（含进度和明天的任务请求）
  function buildFeedbackText() {
    var lines = [];
    var t = todayStr();
    lines.push('【学习反馈】' + t.replace(/-/g, '.'));
    lines.push('');

    var done = sortTasks(data.tasks.filter(function (x) {
      return x.status === 'completed' && localDateOfISO(x.updated_at) === t;
    }));
    var pending = sortTasks(data.tasks.filter(function (x) {
      return x.status !== 'completed' && x.status !== 'skipped' && x.date === t;
    }));

    lines.push('一、今天完成的任务（' + done.length + ' 项）');
    if (done.length) {
      done.forEach(function (x) {
        lines.push('- ' + x.title + '（' + (x.subject || '未分类') + '）预计 ' + x.estimated_minutes + ' 分钟，实际 ' + (x.actual_minutes || 0) + ' 分钟');
      });
    } else {
      lines.push('- （暂无）');
    }
    lines.push('');

    lines.push('二、今天还没完成的任务（' + pending.length + ' 项）');
    if (pending.length) {
      pending.forEach(function (x) {
        lines.push('- ' + x.title + '（' + (x.subject || '未分类') + '）预计 ' + x.estimated_minutes + ' 分钟' + (x.status === 'in_progress' ? '（进行中）' : ''));
      });
    } else {
      lines.push('- （暂无，全部完成 🎉）');
    }
    lines.push('');

    lines.push('三、整体进度');
    lines.push('- 连续打卡 ' + streakInfo().days + ' 天');
    lines.push('- 本周任务完成率 ' + weekRate() + '%');
    lines.push('- 本周已学 ' + (weekStudyMinutes() / 60).toFixed(1) + ' 小时');
    lines.push('- 错题本共 ' + data.mistakes.length + ' 道，其中待复习 ' + data.mistakes.filter(isMistakeDue).length + ' 道');
    var fbDiff = { too_hard: 0, too_easy: 0, not_enough_time: 0 };
    data.tasks.forEach(function (t2) {
      if (t2.difficulty_feedback && fbDiff[t2.difficulty_feedback] !== undefined) fbDiff[t2.difficulty_feedback] += 1;
    });
    lines.push('- 难度反馈：太难 ' + fbDiff.too_hard + ' 次、太简单 ' + fbDiff.too_easy + ' 次、时间不够 ' + fbDiff.not_enough_time + ' 次');
    lines.push('');
    lines.push('四、本周复盘笔记');
    var fbWeek = data.reviews.filter(function (r) { return r.period === 'weekly' && r.date_range === weekRangeLabel(); });
    lines.push(fbWeek.length && fbWeek[fbWeek.length - 1].summary ? fbWeek[fbWeek.length - 1].summary : '（暂无）');
    lines.push('');
    lines.push('五、长期记忆');
    buildMemoryLines().forEach(function (l) { lines.push('- ' + l); });
    lines.push('');
    lines.push('请根据以上进度，以 JSON 格式生成我明天（' + addDays(t, 1).replace(/-/g, '.') + '）的学习任务，放在代码块里输出。');
    lines.push('任务字段：title（必填）、subject、type（new/practice/review/mistake/weekly_review/buffer）、estimated_minutes、priority（high/normal/low）、note。');
    lines.push('参考格式：{"tasks":[{"title":"复习函数单调性","subject":"数学","type":"review","estimated_minutes":45,"priority":"normal","note":""}]}');
    return lines.join('\n');
  }

  // 生成一段「制定计划」提示词：把学习档案和本周数据填进模板，复制后粘贴给任意 AI 工具
  // 页面仍然不联网、不存 Key——真正发请求的是用户在自己打开的 AI 工具里完成
  function buildPromptText() {
    var p = data.profile;
    var hours = (p.daily_available_minutes || 270) / 60;
    var lines = [];
    lines.push('你现在是我的 AI 学习教练。请根据我的情况制定学习计划，并严格按下面的 JSON 格式输出，方便我导入学习软件。');
    lines.push('');
    lines.push('【我的档案】');
    lines.push('- 学习目标：' + (p.goal || '（未填写）') + (p.target_year ? '（' + p.target_year + ' 年）' : ''));
    lines.push('- 每天可用学习时间：' + hours + ' 小时，每周学习 ' + (p.weekly_study_days || 7) + ' 天');
    lines.push('');
    lines.push('【本周学习情况】');
    lines.push('- 任务完成率：' + weekRate() + '%');
    lines.push('- 已学时长：' + (weekStudyMinutes() / 60).toFixed(1) + ' 小时');
    lines.push('- 连续打卡：' + streakInfo().days + ' 天');
    lines.push('- 错题本：共 ' + data.mistakes.length + ' 道，其中待复习 ' + data.mistakes.filter(isMistakeDue).length + ' 道');
    var prDiff = { too_hard: 0, too_easy: 0, not_enough_time: 0 };
    data.tasks.forEach(function (t2) {
      if (t2.difficulty_feedback && prDiff[t2.difficulty_feedback] !== undefined) prDiff[t2.difficulty_feedback] += 1;
    });
    lines.push('- 难度反馈：太难 ' + prDiff.too_hard + ' 次、太简单 ' + prDiff.too_easy + ' 次、时间不够 ' + prDiff.not_enough_time + ' 次');
    var prWeek = data.reviews.filter(function (r) { return r.period === 'weekly' && r.date_range === weekRangeLabel(); });
    lines.push('- 本周复盘笔记：' + (prWeek.length && prWeek[prWeek.length - 1].summary ? prWeek[prWeek.length - 1].summary : '（暂无）'));
    lines.push('');
    lines.push('【长期记忆】');
    buildMemoryLines().forEach(function (l) { lines.push('- ' + l); });
    lines.push('');
    lines.push('【任务 JSON 格式要求】');
    lines.push('1. 只输出 JSON，放在代码块里，不要输出其他说明文字；');
    lines.push('2. 格式：{"tasks":[{"title":"任务标题","subject":"科目","type":"practice","estimated_minutes":45,"priority":"normal","note":"完成标准"}]}');
    lines.push('3. type 取值：new（新课）/ practice（练习）/ review（复习）/ mistake（错题）/ weekly_review（周复盘）/ buffer（机动）');
    lines.push('4. priority 取值：high / normal / low');
    lines.push('5. 任务 4-6 个，总时长不超过 ' + hours + ' 小时，每个任务都要写清可检验的完成标准。');
    return lines.join('\n');
  }

  // file:// 下 navigator.clipboard 经常不可用：先试新 API，失败退回 execCommand
  function copyText(text) {
    var fallback = function () {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var done = false;
      try { done = !!(document.execCommand && document.execCommand('copy')); } catch (e) { done = false; }
      document.body.removeChild(ta);
      showHint(done ? '已复制，去粘贴给 AI 吧' : '复制失败：请手动选择文本复制', 3600);
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        showHint('已复制，去粘贴给 AI 吧');
      }).catch(fallback);
    } else {
      fallback();
    }
  }

  /* ---------------- 第四阶段：错题本 ---------------- */
  // 间隔复习天数（与需求文档 v1.3 / 8.8 一致）：0→1天、1→3天、2→7天、3→14天、4→30天
  var REVIEW_INTERVALS = [1, 3, 7, 14, 30];
  var mistFilterSubject = '全部';
  var mistMasteryFilter = 'all';

  // 错题逐字段补默认值，防止手改数据或旧版本缺字段导致页面报错
  function fixMistake(m) {
    var src = m && typeof m === 'object' ? m : {};
    var mastery = parseInt(src.mastery_level, 10);
    if (isNaN(mastery)) mastery = 1;
    mastery = Math.max(1, Math.min(4, mastery));
    var stage = parseInt(src.review_stage, 10);
    if (isNaN(stage)) stage = 0;
    stage = Math.max(0, Math.min(4, stage));
    return {
      id: typeof src.id === 'string' && src.id ? src.id : uid(),
      question: typeof src.question === 'string' ? src.question : '',
      subject: typeof src.subject === 'string' ? src.subject : '',
      my_answer: typeof src.my_answer === 'string' ? src.my_answer : '',
      correct_answer: typeof src.correct_answer === 'string' ? src.correct_answer : '',
      error_reason: typeof src.error_reason === 'string' ? src.error_reason : '',
      knowledge_point: typeof src.knowledge_point === 'string' ? src.knowledge_point : '',
      mastery_level: mastery,
      review_stage: stage,
      review_date: /^\d{4}-\d{2}-\d{2}$/.test(String(src.review_date || '')) ? src.review_date : addDays(todayStr(), REVIEW_INTERVALS[stage]),
      last_reviewed_at: typeof src.last_reviewed_at === 'string' ? src.last_reviewed_at : '',
      review_count: Number(src.review_count) || 0,
      wrong_count: Number(src.wrong_count) || 0,
      review_history: Array.isArray(src.review_history) ? src.review_history : [],
      created_at: typeof src.created_at === 'string' ? src.created_at : nowISO(),
      updated_at: typeof src.updated_at === 'string' ? src.updated_at : nowISO()
    };
  }

  function getMistake(id) {
    for (var i = 0; i < data.mistakes.length; i++) {
      if (data.mistakes[i].id === id) return data.mistakes[i];
    }
    return null;
  }

  // 已掌握（第 4 阶段毕业）的错题不再安排复习
  function isMistakeDue(m) {
    return m.review_stage < 4 && m.review_date <= todayStr();
  }

  function masteryPercent(m) {
    return Math.round((m.mastery_level / 4) * 100);
  }

  function mistakeSubjects() {
    var out = [];
    data.mistakes.forEach(function (m) {
      if (m.subject && out.indexOf(m.subject) < 0) out.push(m.subject);
    });
    return out;
  }

  // 到期优先、错得多的优先，其余按下次复习日期排序
  function sortMistakes(list) {
    return list.slice().sort(function (a, b) {
      var da = isMistakeDue(a) ? 0 : 1;
      var db = isMistakeDue(b) ? 0 : 1;
      if (da !== db) return da - db;
      if (a.wrong_count !== b.wrong_count) return b.wrong_count - a.wrong_count;
      if (a.review_date !== b.review_date) return a.review_date < b.review_date ? -1 : 1;
      return 0;
    });
  }

  function filteredMistakes() {
    return sortMistakes(data.mistakes.filter(function (m) {
      if (mistFilterSubject !== '全部' && m.subject !== mistFilterSubject) return false;
      if (mistMasteryFilter === 'due' && !isMistakeDue(m)) return false;
      if (mistMasteryFilter === 'mastered' && m.review_stage < 4) return false;
      if (mistMasteryFilter === 'weak' && m.wrong_count < 1) return false;
      return true;
    }));
  }

  function kpList(m) {
    return String(m.knowledge_point || '')
      .split(/[、，,;；/]/)
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  function truncate(s, n) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function mistakeMobileHtml(m) {
    var chips = ['<span class="chip">' + escapeHtml(m.subject || '未分类') + '</span>'];
    if (isMistakeDue(m)) chips.push('<span class="chip pink">⏰ 今天到期</span>');
    if (m.review_stage >= 4) chips.push('<span class="chip green">已掌握</span>');
    if (m.wrong_count >= 2) chips.push('<span class="chip pink">已错 ' + m.wrong_count + ' 次</span>');

    var kps = kpList(m);
    var html = '<div class="mistake">';
    html += '<div class="m-head"><div class="m-tags">' + chips.join('') + '</div>' +
      '<button type="button" class="sec-link" data-act="mist-del" data-id="' + escapeHtml(m.id) + '">删除 ✕</button></div>';
    html += '<p class="m-q">📖 ' + escapeHtml(m.question) + '</p>';
    html += '<div class="panel-row">';
    html += '<div class="panel bad"><div class="panel-title">❌ 错误原因</div>' + escapeHtml(m.error_reason || '暂无记录') + '</div>';
    html += '<div class="panel good"><div class="panel-title">💡 正确思路</div>' + escapeHtml(m.correct_answer || '暂无解析') + '</div>';
    html += '</div>';
    if (kps.length) {
      html += '<div class="kp-row">' + kps.map(function (k) { return '<span class="kp">' + escapeHtml(k) + '</span>'; }).join('') + '</div>';
    }
    html += '<div class="m-meta">';
    html += '<span>📅 下次复习日期 <b style="color: #3f4459">' + (m.review_stage >= 4 ? '已完全掌握' : escapeHtml(m.review_date)) + '</b></span>';
    html += '<div class="m-mastery"><span>掌握程度</span><div class="bar"><i style="width: ' + masteryPercent(m) + '%"></i></div><b>' + m.mastery_level + '/4</b></div>';
    html += '</div>';
    html += '<p class="muted" style="margin: 0 0 4px">已复习 ' + m.review_count + ' 次 · 答错 ' + m.wrong_count + ' 次' +
      (m.my_answer ? ' · 我的答案：' + escapeHtml(truncate(m.my_answer, 30)) : '') + '</p>';
    html += '<div class="m-actions">';
    html += '<button type="button" class="btn btn-pink" data-act="mist-wrong" data-id="' + escapeHtml(m.id) + '">🧠 再想想<i>先思考一下</i></button>';
    html += '<button type="button" class="btn btn-primary" data-act="mist-mastered" data-id="' + escapeHtml(m.id) + '">✅ 已掌握<i>答对了，再接再厉！</i></button>';
    html += '<button type="button" class="btn btn-green" data-act="mist-later" data-id="' + escapeHtml(m.id) + '">🕐 稍后复习<i>换个时间再学</i></button>';
    html += '</div></div>';
    return html;
  }

  function mistakeDesktopHtml(m, num) {
    var meta = subjectMeta(m.subject);
    var kps = kpList(m);
    var state = m.review_stage >= 4
      ? '<span class="chip green">已掌握</span>'
      : (m.wrong_count >= 2 ? '<span class="chip pink">需加强</span>' : '<span class="chip green">待复习</span>');
    var html = '<div class="rv-item">';
    html += '<div class="rv-head"><span class="rv-num">' + num + '</span><p class="rv-q">' + escapeHtml(m.question) + '</p></div>';
    html += '<div class="rv-sub">';
    html += '<span class="chip">' + meta.icon + ' ' + escapeHtml(m.subject || '未分类') + '</span>';
    html += '<span class="chip gray">错误原因：' + escapeHtml(truncate(m.error_reason || '暂无记录', 14)) + '</span>';
    if (kps.length) html += '<span class="chip gray">' + escapeHtml(truncate(kps[0], 12)) + '</span>';
    html += '<span class="chip" style="margin-left: auto">' + state + '</span>';
    html += '</div>';
    html += '<div class="rv-panels">';
    html += '<div class="panel good"><div class="panel-title">💡 正确思路</div>' + escapeHtml(m.correct_answer || '暂无解析') + '</div>';
    html += '<div class="panel" style="background: #f8f7ff; color: #5d6278"><div class="panel-title">🔗 关联知识点</div>' + (kps.length ? kps.map(function (k) { return escapeHtml(k); }).join('、') : '暂无') + '</div>';
    html += '</div>';
    html += '<div class="rv-foot">';
    html += '<span>📅 下次复习日期 <b style="color: #3f4459">' + (m.review_stage >= 4 ? '已完全掌握' : escapeHtml(m.review_date)) + '</b></span>';
    html += '<div class="rv-mastery"><span>掌握程度</span><div class="bar"><i style="width: ' + masteryPercent(m) + '%"></i></div><b>' + masteryPercent(m) + '%</b></div>';
    html += '<button type="button" class="btn-review pink" data-act="mist-wrong" data-id="' + escapeHtml(m.id) + '">再想想</button>';
    html += '<button type="button" class="btn-review" data-act="mist-mastered" data-id="' + escapeHtml(m.id) + '">已掌握</button>';
    html += '<button type="button" class="btn-review" data-act="mist-del" data-id="' + escapeHtml(m.id) + '">删除</button>';
    html += '</div></div>';
    return html;
  }

  function renderMistakeStats() {
    var total = data.mistakes.length;
    var due = data.mistakes.filter(isMistakeDue).length;
    var mastered = data.mistakes.filter(function (m) { return m.review_stage >= 4; }).length;
    var weak = data.mistakes.filter(function (m) { return m.wrong_count >= 2; }).length;
    var week = weekBounds();
    var weekNew = data.mistakes.filter(function (m) {
      var d = localDateOfISO(m.created_at);
      return d >= week.start && d <= week.end;
    }).length;
    var weekDue = data.mistakes.filter(function (m) {
      return m.review_stage < 4 && m.review_date >= week.start && m.review_date <= week.end;
    }).length;

    setText('mist-stat-total', total);
    setText('mist-stat-total-note', weekNew ? ('本周新增 ' + weekNew + ' 题') : '还没有错题，点右上「＋ 新增错题」');
    setText('mist-stat-due', due);
    setText('mist-stat-due-note', due ? ('今天到期 ' + due + ' 题，本周共 ' + weekDue + ' 题') : '今天没有到期的错题 🎉');
    setText('mist-stat-mastered', mastered);
    setText('mist-stat-mastered-note', total ? ('掌握率 ' + Math.round((mastered / total) * 100) + '%') : '暂无数据');
    setText('mist-stat-wrong', total ? ((Math.round((weak / total) * 1000) / 10) + '%') : '0%');
    setText('mist-stat-wrong-note', weak ? (weak + ' 题错过 2 次以上') : '没有反复出错的题，很棒');
  }

  function renderMistakeFilters() {
    var host = $('mist-filters');
    if (host) {
      var subs = ['全部'].concat(mistakeSubjects());
      host.innerHTML = subs.map(function (s) {
        return '<button type="button" class="fchip' + (s === mistFilterSubject ? ' active' : '') + '" data-mist-subject="' + escapeHtml(s) + '">' + escapeHtml(s) + '</button>';
      }).join('');
    }
    var toolHost = $('mist-toolbar-subjects');
    if (toolHost) {
      var subs2 = ['全部'].concat(mistakeSubjects());
      toolHost.innerHTML = subs2.map(function (s) {
        return '<button type="button" class="schip' + (s === mistFilterSubject ? ' active' : '') + '" data-mist-subject="' + escapeHtml(s) + '">' + escapeHtml(s) + '</button>';
      }).join('') + '<button type="button" class="schip plain" data-open="modal-mistake">＋ 新增错题</button>';
    }
    document.querySelectorAll('[data-mist-mastery]').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-mist-mastery') === mistMasteryFilter);
    });
  }

  function renderMistakeList() {
    var list = filteredMistakes();
    var emptyNew = data.mistakes.length === 0;
    var mobile = $('mist-mobile-list');
    if (mobile) {
      mobile.innerHTML = list.length
        ? list.map(mistakeMobileHtml).join('')
        : '<div class="task-empty"><b>' + (emptyNew ? '还没有错题' : '没有符合条件的错题') + '</b>' +
          (emptyNew ? '点「＋ 新增错题」把做错的题记下来，系统会按间隔复习提醒你。' : '换个筛选条件试试。') + '</div>';
    }
    var desktop = $('mist-desktop-list');
    if (desktop) {
      desktop.innerHTML = list.length
        ? list.map(function (m, i) { return mistakeDesktopHtml(m, i + 1); }).join('')
        : '<div class="task-empty"><b>' + (emptyNew ? '还没有错题' : '没有符合条件的错题') + '</b>' +
          (emptyNew ? '点右上「＋ 新增错题」把做错的题记下来。' : '换个筛选条件试试。') + '</div>';
    }
  }

  function renderMistakeSide() {
    var due = sortMistakes(data.mistakes.filter(isMistakeDue));
    setText('mist-due-head', '今日到期（' + due.length + '）');
    var host = $('mist-due-list');
    if (host) {
      host.innerHTML = due.slice(0, 6).map(function (m) {
        var meta = subjectMeta(m.subject);
        return '<div class="due-row"><span class="due-subj">' + meta.icon + '</span>' +
          '<div class="due-main"><b>' + escapeHtml(truncate(m.question, 24)) + '</b><span>' +
          escapeHtml(m.subject || '未分类') + ' · 🕐 今天</span></div></div>';
      }).join('') || '<p class="muted">今天没有到期的错题。</p>';
    }
    var eh = $('mist-eh');
    if (eh) {
      eh.innerHTML = REVIEW_INTERVALS.map(function (d) {
        var day = addDays(todayStr(), d);
        var n = data.mistakes.filter(function (m) { return m.review_stage < 4 && m.review_date === day; }).length;
        return '<div class="eh-row"><span class="eh-day">' + d + ' 天</span> ' + day + (n ? '（' + n + '题）' : '（暂无）') + '</div>';
      }).join('');
    }
  }

  function renderMistakeDueGrid() {
    var due = data.mistakes.filter(isMistakeDue).length;
    var week = weekBounds();
    var weekDone = 0;
    data.mistakes.forEach(function (m) {
      m.review_history.forEach(function (h) {
        if (h && h.date >= week.start && h.date <= week.end) weekDone += 1;
      });
    });
    setText('mist-due-num', due);
    setText('mist-due-note', due ? '加油，今天也要复习！' : '今天没有到期错题，继续保持！');
    setText('mist-prog-inner', weekDone + '/' + (weekDone + due));
    var pct = (weekDone + due) ? Math.round((weekDone / (weekDone + due)) * 100) : 0;
    setText('mist-prog-pct', pct + '%');
    setText('mist-prog-note', due ? ('本周已复习 ' + weekDone + ' 题，还剩 ' + due + ' 题') : '本周暂无待复习错题');
  }

  function renderMistakes() {
    renderMistakeStats();
    renderMistakeFilters();
    renderMistakeList();
    renderMistakeSide();
    renderMistakeDueGrid();
  }

  function handleMistakeAction(act, id) {
    var m = getMistake(id);
    if (!m) return;
    var today = todayStr();

    if (act === 'mist-wrong') {
      var nextDate = '';
      var ok = commit(function () {
        m.wrong_count += 1;
        m.review_count += 1;
        m.last_reviewed_at = nowISO();
        m.review_history.push({ date: today, result: 'wrong' });
        m.review_stage = Math.max(0, m.review_stage - 1);
        m.review_date = addDays(today, REVIEW_INTERVALS[m.review_stage]);
        nextDate = m.review_date;
      });
      if (ok) showHint('已记录「再想想」，' + nextDate + ' 再来复习');
      return;
    }

    if (act === 'mist-mastered') {
      var masteredNow = false;
      var ok = commit(function () {
        m.review_count += 1;
        m.last_reviewed_at = nowISO();
        m.review_history.push({ date: today, result: 'correct' });
        m.review_stage = Math.min(4, m.review_stage + 1);
        if (m.review_stage >= 4) {
          m.review_date = '';
          masteredNow = true;
        } else {
          m.review_date = addDays(today, REVIEW_INTERVALS[m.review_stage]);
        }
      });
      if (ok) showHint(masteredNow ? '恭喜！这道题已经完全掌握 🎉' : '已掌握，' + m.review_date + ' 再来巩固');
      return;
    }

    if (act === 'mist-later') {
      var ok = commit(function () {
        m.review_date = addDays(today, 1);
        m.updated_at = nowISO();
      });
      if (ok) showHint('已推迟，明天再来复习');
      return;
    }

    if (act === 'mist-del') {
      if (!window.confirm('确定删除这道错题吗？删除后无法恢复。')) return;
      var ok = commit(function () {
        data.mistakes = data.mistakes.filter(function (x) { return x.id !== id; });
      });
      if (ok) showHint('已删除错题');
    }
  }

  /* ---------------- 本周计划看板与本地排期 ---------------- */
  function boardCardHtml(t, done) {
    var meta = subjectMeta(t.subject);
    var stars = t.priority === 'high' ? '★★★' : (t.priority === 'low' ? '★☆☆' : '★★☆');
    var hours = t.estimated_minutes / 60;
    var hoursText = Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
    return '<div class="board-card">' +
      '<div class="bc-top"><span class="bc-ico">' + meta.icon + '</span>' +
      '<div><div class="bc-title">' + escapeHtml(t.title) + '</div>' +
      '<div class="bc-sub">' + escapeHtml(t.subject || '未分类') + ' · 截止 ' + escapeHtml(t.date.slice(5).replace('-', '月') + '日') + '</div></div></div>' +
      '<div class="bc-meta"><span>⏱ ' + hoursText + ' 小时</span>' +
      (done ? '<span class="chip green">已完成</span>' : '<span class="stars">' + stars + '</span>') +
      '</div></div>';
  }

  function renderPlan() {
    var b = weekBounds();
    var weekTasks = data.tasks.filter(function (x) {
      return x.date >= b.start && x.date <= b.end && x.status !== 'skipped';
    });
    var completed = weekTasks.filter(function (x) { return x.status === 'completed'; });
    var rate = weekTasks.length ? Math.round((completed.length / weekTasks.length) * 100) : 0;

    setText('plan-ring-val', rate + '%');
    setText('plan-gm-done', completed.length);
    setText('plan-gm-hours', (weekStudyMinutes() / 60).toFixed(1));
    var goalHours = Math.round((Number(data.profile.weekly_study_days) * Number(data.profile.daily_available_minutes)) / 60 * 10) / 10;
    setText('plan-gm-goal', goalHours);

    // 看板三列：进行中=已开始/今天/逾期的未完成任务；待开始=本周未来的任务；已完成=本周已打卡
    var todo = [], doing = [], done = [];
    var overdue = data.tasks.filter(function (x) {
      return (x.status === 'pending' || x.status === 'postponed') && x.date < b.start;
    });
    weekTasks.forEach(function (t) {
      if (t.status === 'completed') done.push(t);
      else if (t.status === 'in_progress' || t.date <= todayStr()) doing.push(t);
      else todo.push(t);
    });
    doing = overdue.concat(doing);
    todo.sort(function (a, b2) { return a.date < b2.date ? -1 : 1; });
    done.sort(function (a, b2) { return (b2.updated_at || '') < (a.updated_at || '') ? -1 : 1; });

    var hostTodo = $('plan-board-todo');
    var hostDoing = $('plan-board-doing');
    var hostDone = $('plan-board-done');
    if (hostTodo) hostTodo.innerHTML = todo.map(function (t) { return boardCardHtml(t, false); }).join('') || '<p class="muted" style="margin: 8px 4px">暂无任务</p>';
    if (hostDoing) hostDoing.innerHTML = doing.map(function (t) { return boardCardHtml(t, false); }).join('') || '<p class="muted" style="margin: 8px 4px">暂无任务</p>';
    if (hostDone) hostDone.innerHTML = done.slice(0, 12).map(function (t) { return boardCardHtml(t, true); }).join('') || '<p class="muted" style="margin: 8px 4px">暂无任务</p>';
    setText('plan-count-todo', todo.length);
    setText('plan-count-doing', doing.length);
    setText('plan-count-done', done.length);
  }

  // 本地智能排期：不联网。把本周及逾期未完成的任务按「每天可学时长」顺延重排
  function planGenerate() {
    var b = weekBounds();
    var cap = Number(data.profile.daily_available_minutes) || 270;
    var moved = 0;
    var overflow = 0;
    var total = 0;

    var ok = commit(function () {
      var today = todayStr();
      var pool = data.tasks.filter(function (x) {
        return (x.status === 'pending' || x.status === 'postponed' || x.status === 'in_progress') && x.date <= b.end;
      });
      total = pool.length;
      pool.sort(function (a, b2) { return a.date < b2.date ? -1 : 1; });

      var dayLoad = {};
      pool.forEach(function (t) {
        var placed = false;
        for (var i = 0; ; i++) {
          var cur = addDays(today, i);
          if (cur > b.end) break;
          var load = dayLoad[cur] || 0;
          if (load + t.estimated_minutes <= cap) {
            dayLoad[cur] = load + t.estimated_minutes;
            if (cur !== t.date) moved += 1;
            t.date = cur;
            t.updated_at = nowISO();
            placed = true;
            break;
          }
        }
        if (!placed) overflow += 1;
      });
    });

    if (!ok) return;
    if (!total) {
      showHint('本周没有需要排期的未完成任务');
      return;
    }
    var hoursText = (cap / 60).toFixed(1);
    showHint('已按每天 ' + hoursText + ' 小时上限重新排期：调整了 ' + moved + ' 个任务' + (overflow ? '，' + overflow + ' 个超出本周容量，保留原日期' : ''), 4200);
  }

  /* ---------------- 错题表单 ---------------- */
  function openMistakeModal() {
    $('f-mist-question').value = '';
    $('f-mist-subject').value = '';
    $('f-mist-my').value = '';
    $('f-mist-correct').value = '';
    $('f-mist-reason').value = '';
    $('f-mist-kp').value = '';
    $('f-mist-mastery').value = '1';
    $('f-mist-error').textContent = '';
    openModal('modal-mistake');
    setTimeout(function () {
      var el = $('f-mist-question');
      if (el) el.focus();
    }, 60);
  }

  function saveMistake() {
    var question = $('f-mist-question').value.trim();
    var error = '';
    if (!question) error = '请填写题目内容。';
    else if (question.length > 200) error = '题目最多 200 个字。';

    if (error) {
      $('f-mist-error').textContent = error;
      return;
    }

    var mastery = parseInt($('f-mist-mastery').value, 10) || 1;
    var ok = commit(function () {
      data.mistakes.push(fixMistake({
        id: uid(),
        question: question,
        subject: $('f-mist-subject').value.trim(),
        my_answer: $('f-mist-my').value.trim(),
        correct_answer: $('f-mist-correct').value.trim(),
        error_reason: $('f-mist-reason').value.trim(),
        knowledge_point: $('f-mist-kp').value.trim(),
        mastery_level: mastery,
        review_stage: 0,
        review_date: addDays(todayStr(), 1)
      }));
    });
    if (!ok) return;
    closeModals();
    renderMistakes();
    showHint('错题已加入错题本，明天安排第一次复习');
  }

  /* ---------------- 每周复盘与复习日历 ---------------- */
  var calMonth = null; // 复习日历当前查看的月份（Date 对象），null 表示本月

  // 本周 7 天每天的完成时长（分钟），按打卡完成时间归入本地日历日
  function weekDayMinutes() {
    var b = weekBounds();
    var days = [];
    var map = {};
    for (var i = 0; i < 7; i++) {
      var d = addDays(b.start, i);
      map[d] = i;
      days.push({ date: d, minutes: 0 });
    }
    data.tasks.forEach(function (t) {
      if (t.status !== 'completed' || !t.updated_at) return;
      var day = localDateOfISO(t.updated_at);
      if (map[day] === undefined) return;
      days[map[day]].minutes += Number(t.actual_minutes) || 0;
    });
    return days;
  }

  // 本周每天错题复习正确率（%）；当天无记录的沿用前一天；整周无记录返回 null
  function weekReviewRates() {
    var b = weekBounds();
    var days = [];
    var map = {};
    for (var i = 0; i < 7; i++) {
      var d = addDays(b.start, i);
      map[d] = i;
      days.push({ correct: 0, total: 0 });
    }
    data.mistakes.forEach(function (m) {
      (m.review_history || []).forEach(function (h) {
        if (!h.date || map[h.date] === undefined) return;
        days[map[h.date]].total += 1;
        if (h.result === 'correct') days[map[h.date]].correct += 1;
      });
    });
    var rates = [];
    var prev = 0;
    var any = false;
    days.forEach(function (x) {
      if (x.total > 0) {
        prev = Math.round(x.correct / x.total * 100);
        any = true;
      }
      rates.push(prev);
    });
    return any ? rates : null;
  }

  // 历史上最长连续打卡天数（用于复盘卡片展示）
  function longestStreak() {
    var set = {};
    data.tasks.forEach(function (x) {
      if (x.status === 'completed') set[localDateOfISO(x.updated_at) || x.date] = true;
    });
    var sorted = Object.keys(set).sort();
    var best = 0;
    var run = 0;
    for (var i = 0; i < sorted.length; i++) {
      if (i === 0 || addDays(sorted[i - 1], 1) === sorted[i]) run += 1;
      else run = 1;
      if (run > best) best = run;
    }
    return best;
  }

  /* ---------------- 复盘笔记（v1.3 §8.6 reviews 落盘） ---------------- */
  function weekRangeLabel() {
    var b = weekBounds();
    var s = dateFromStr(b.start);
    var e = dateFromStr(b.end);
    return (s.getMonth() + 1) + '月' + s.getDate() + '日 - ' + (e.getMonth() + 1) + '月' + e.getDate() + '日';
  }

  function renderReviewNotes() {
    var range = weekRangeLabel();
    var list = data.reviews.filter(function (r) { return r.period === 'weekly'; });
    list.sort(function (a, b) { return (b.created_at || '') < (a.created_at || '') ? -1 : 1; });
    var current = list.filter(function (r) { return r.date_range === range; })[0];
    var ta = $('review-note-text');
    if (ta) ta.value = current ? current.summary : '';
    var host = $('review-note-list');
    if (host) {
      if (!list.length) {
        host.innerHTML = '<p class="muted" style="margin:0;font-size:12px">还没有复盘记录，保存本周笔记后会显示在这里。</p>';
      } else {
        host.innerHTML = list.slice(0, 5).map(function (r) {
          var d = r.created_at ? localDateOfISO(r.created_at) : '';
          return '<div style="padding:10px 12px;border:1px solid #f3f0fb;border-radius:12px;margin-bottom:8px;background:#fcfbff">' +
            '<div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px"><b style="font-size:12px;color:#3f4459">' + escapeHtml(r.date_range || '') + '</b><span class="muted">' + (d ? d.slice(5) : '') + '</span></div>' +
            '<p class="muted" style="margin:0;font-size:12px;line-height:1.7">' + escapeHtml(r.summary || '') + '</p></div>';
        }).join('');
      }
    }
  }

  function saveReviewNote() {
    var ta = $('review-note-text');
    var val = ta ? String(ta.value || '').trim() : '';
    var err = $('review-note-error');
    if (!val) {
      if (err) err.textContent = '请先写一点复盘内容。';
      return;
    }
    if (val.length > 500) {
      if (err) err.textContent = '复盘最多 500 个字。';
      return;
    }
    if (err) err.textContent = '';
    var range = weekRangeLabel();
    var ok = commit(function () {
      var found = null;
      for (var i = 0; i < data.reviews.length; i++) {
        if (data.reviews[i].period === 'weekly' && data.reviews[i].date_range === range) { found = data.reviews[i]; break; }
      }
      if (found) {
        found.summary = val;
        found.created_at = nowISO();
      } else {
        data.reviews.push({ id: nowISO(), period: 'weekly', date_range: range, summary: val, created_at: nowISO() });
      }
    });
    if (!ok) {
      if (err) err.textContent = '保存失败：本地存储不可用，请检查浏览器设置。';
      return;
    }
    showHint('本周复盘已保存');
  }

  function renderReviewWeek() {
    var b = weekBounds();
    var weekTasks = data.tasks.filter(function (t) {
      return t.date >= b.start && t.date <= b.end && t.status !== 'skipped';
    });
    var done = weekTasks.filter(function (t) { return t.status === 'completed'; }).length;
    var rate = weekTasks.length ? Math.round(done / weekTasks.length * 100) : 0;

    var start = dateFromStr(b.start);
    var end = dateFromStr(b.end);
    var range = (start.getMonth() + 1) + '月' + start.getDate() + '日 - ' + (end.getMonth() + 1) + '月' + end.getDate() + '日';
    var wr = $('review-week-range');
    if (wr) wr.textContent = '📅 ' + range + ' ⌄';

    var donut = $('review-donut');
    if (donut) donut.style.background = 'conic-gradient(#7b68f2 0 ' + rate + '%, #eeeafc ' + rate + '% 100%)';
    setText('review-donut-val', rate + '%');
    setText('review-leg-done', rate + '%');
    setText('review-leg-todo', (100 - rate) + '%');

    var si = streakInfo();
    var longest = Math.max(longestStreak(), si.days);
    setText('review-streak-num', si.days);
    var note = $('review-streak-note');
    if (note) {
      note.textContent = si.ongoing
        ? '连续打卡中 · 最长 ' + longest + ' 天'
        : (si.days >= 1 ? '昨天有打卡，今天继续！' : '今天还没有打卡，先完成一个任务吧');
    }
    var pill = $('review-streak-pill');
    if (pill) {
      pill.textContent = si.days >= 7 ? '👑 连续 7 天以上，坚持就是进步！'
        : (si.days >= 1 ? '🔥 保持住，别断签哦' : '✨ 今天开始打卡吧');
    }

    var days = weekDayMinutes();
    var max = 0;
    days.forEach(function (x) { if (x.minutes > max) max = x.minutes; });
    var labels = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    var html = '';
    days.forEach(function (x, i) {
      var height = max ? Math.max(4, Math.round(x.minutes / max * 100)) : 0;
      html += '<div class="bar-col"><span class="bar-val">' + (x.minutes / 60).toFixed(1) + '</span>'
        + '<div class="bar-fill" style="height: ' + height + '%"></div>'
        + '<span class="bar-label">' + labels[i] + '</span></div>';
    });
    var bars = $('review-bars');
    if (bars) bars.innerHTML = html;

    var rates = weekReviewRates();
    var line = $('review-line');
    var lineNote = $('review-line-note');
    if (line && lineNote) {
      var xs = [40, 120, 200, 280, 360, 440, 520];
      var pts = [];
      for (var i2 = 0; i2 < 7; i2++) {
        var r = rates ? rates[i2] : 0;
        pts.push(xs[i2] + ',' + (150 - r / 100 * 120));
        var dot = $('rev-dot-' + i2);
        if (dot) dot.setAttribute('cy', 150 - r / 100 * 120);
      }
      line.setAttribute('points', pts.join(' '));
      lineNote.textContent = rates ? '' : '本周还没有错题复习记录，去错题本复习一下吧';
    }
  }

  function renderReviewSummary() {
    var b = weekBounds();
    var today = todayStr();
    var weekTasks = data.tasks.filter(function (t) {
      return t.date >= b.start && t.date <= b.end && t.status !== 'skipped';
    });
    var done = weekTasks.filter(function (t) { return t.status === 'completed'; }).length;
    var rate = weekTasks.length ? Math.round(done / weekTasks.length * 100) : 0;
    var overdue = data.tasks.filter(function (t) {
      return (t.status === 'pending' || t.status === 'postponed' || t.status === 'in_progress') && t.date < today;
    }).length;
    var dueMist = data.mistakes.filter(isMistakeDue).length;
    var wrongMist = data.mistakes.filter(function (m) { return m.wrong_count >= 2; }).length;
    var reviewTotal = 0;
    var reviewCorrect = 0;
    data.mistakes.forEach(function (m) {
      (m.review_history || []).forEach(function (h) {
        if (!h.date || h.date < b.start || h.date > b.end) return;
        reviewTotal += 1;
        if (h.result === 'correct') reviewCorrect += 1;
      });
    });
    var reviewRate = reviewTotal ? Math.round(reviewCorrect / reviewTotal * 100) : null;
    var si = streakInfo();
    var totalMinutes = 0;
    weekDayMinutes().forEach(function (x) { totalMinutes += x.minutes; });
    var goalMinutes = (Number(data.profile.daily_available_minutes) || 270) * (Number(data.profile.weekly_study_days) || 1);

    var bright = [];
    if (done > 0 && rate >= 60) bright.push('本周任务完成率 ' + rate + '%，达标！');
    else if (done > 0) bright.push('本周完成了 ' + done + ' 个任务，继续保持');
    if (si.days >= 3) bright.push('连续打卡 ' + si.days + ' 天，太棒了！');
    if (reviewTotal > 0 && reviewRate >= 70) bright.push('错题复习正确率 ' + reviewRate + '%');
    if (!bright.length) bright.push('本周暂无数据，先完成一个小任务开始吧');

    var warns = [];
    if (overdue > 0) warns.push('有 ' + overdue + ' 个任务已逾期，记得安排');
    if (dueMist > 0) warns.push('还有 ' + dueMist + ' 道错题到期未复习');
    if (wrongMist > 0) warns.push(wrongMist + ' 道错题反复出错，需要加强');
    if (totalMinutes > 0 && totalMinutes < goalMinutes) warns.push('本周学习时长未达到目标');
    if (!warns.length) warns.push('没有明显问题，继续保持！');

    var suggests = [];
    if (overdue > 0) suggests.push('用「智能排期」把逾期任务重新安排');
    if (dueMist > 0) suggests.push('今天优先复习到期的 ' + dueMist + ' 道错题');
    if (totalMinutes < goalMinutes) suggests.push('本周时长不够，周末可以适当加量');
    if (wrongMist > 0) suggests.push('反复错的题放慢节奏，理解后再推进');
    suggests.push('保持每天打卡，让学习变成习惯');

    var love = si.days >= 3
      ? '连续打卡 ' + si.days + ' 天，这份坚持就是最大的进步！'
      : '每一分钟的专注都算数，下周继续加油！';

    var li = function (s) { return '<li>' + s + '</li>'; };
    var brightUl = $('review-bright');
    if (brightUl) brightUl.innerHTML = bright.map(li).join('');
    var warnUl = $('review-warn');
    if (warnUl) warnUl.innerHTML = warns.map(li).join('');
    var sugUl = $('review-suggest');
    if (sugUl) sugUl.innerHTML = suggests.map(li).join('');
    var loveEl = $('review-love');
    if (loveEl) loveEl.textContent = love;
  }

  function renderReviewSide() {
    var b = weekBounds();
    var counts = { too_easy: 0, just_right: 0, too_hard: 0, not_enough_time: 0 };
    data.tasks.forEach(function (t) {
      if (t.difficulty_feedback && counts[t.difficulty_feedback] !== undefined) counts[t.difficulty_feedback] += 1;
    });
    var total = counts.too_easy + counts.just_right + counts.too_hard + counts.not_enough_time;
    var pct = function (n) { return total ? Math.round(n / total * 100) + '%' : '0%'; };
    setText('review-diff-total', total);
    setText('review-diff-easy', pct(counts.too_easy));
    setText('review-diff-right', pct(counts.just_right));
    setText('review-diff-hard', pct(counts.too_hard));
    setText('review-diff-time', pct(counts.not_enough_time));
    var donut = $('review-diff-donut');
    if (donut) {
      if (total) {
        var a = counts.too_easy / total * 100;
        var c = a + counts.just_right / total * 100;
        var d2 = c + counts.too_hard / total * 100;
        donut.style.background = 'conic-gradient(#5ee3b8 0 ' + a + '%, #7ec2ff ' + a + '% ' + c + '%, #b3a8ff ' + c + '% ' + d2 + '%, #ffb0bd ' + d2 + '% 100%)';
      } else {
        donut.style.background = 'conic-gradient(#eeeafc 0 100%)';
      }
    }
    var tip = $('review-diff-tip');
    if (tip) {
      if (!total) tip.textContent = '💡 完成任务时填写难度反馈，这里会有统计';
      else if (counts.too_hard / total > 0.4) tip.textContent = '💡 任务偏难，可以试试拆成小任务或降低难度';
      else tip.textContent = '💡 难度适中的任务更有助于成长哦！';
    }

    var weekTasks = data.tasks.filter(function (t) {
      return t.date >= b.start && t.date <= b.end && t.status !== 'skipped';
    });
    var done = weekTasks.filter(function (t) { return t.status === 'completed'; }).length;
    var rate = weekTasks.length ? Math.round(done / weekTasks.length * 100) : 0;
    var minutes = weekStudyMinutes();
    var end = dateFromStr(b.end);
    var rec = $('review-rec-line');
    if (rec) {
      rec.innerHTML = '<div class="rec-item"><span class="rec-dot"></span><div class="rec-card"><b>'
        + (end.getMonth() + 1) + '月' + end.getDate() + '日</b>本周复盘<br />完成率 ' + rate + '%<br />学习时长 '
        + (minutes / 60).toFixed(1) + ' 小时</div></div>';
    }
    var recNote = $('review-rec-note');
    if (recNote) recNote.textContent = '历史周报将在后续版本保存，目前只展示本周';
  }

  // 复习日历：按月展示每天到期的错题数（按 review_date 命中且未毕业）
  function renderCalendar() {
    var base = calMonth || new Date();
    var y = base.getFullYear();
    var m = base.getMonth();
    var title = $('cal-title');
    if (title) title.textContent = y + '年' + (m + 1) + '月';

    var daysInMonth = new Date(y, m + 1, 0).getDate();
    var startDow = new Date(y, m, 1).getDay();
    var today = todayStr();
    var monthKey = y + '-' + pad2(m + 1);

    var dueMap = {};
    data.mistakes.forEach(function (x) {
      if (!x.review_date || x.review_stage >= 4) return;
      var key = String(x.review_date).slice(0, 10);
      if (key.slice(0, 7) === monthKey) dueMap[key] = (dueMap[key] || 0) + 1;
    });

    var cells = [];
    var dows = ['日', '一', '二', '三', '四', '五', '六'];
    dows.forEach(function (w) { cells.push('<div class="cal-dow">' + w + '</div>'); });
    var i3;
    for (i3 = 0; i3 < startDow; i3++) cells.push('<div class="cal-cell blank"></div>');
    for (var d3 = 1; d3 <= daysInMonth; d3++) {
      var key = monthKey + '-' + pad2(d3);
      var due = dueMap[key] || 0;
      var cls = 'cal-cell';
      if (due) cls += ' has';
      if (key === today) cls += ' today';
      else if (key < today) cls += ' past';
      cells.push('<div class="' + cls + '">' + d3 + (due ? '<i>' + due + '</i>' : '') + '</div>');
    }
    var grid = $('cal-grid');
    if (grid) grid.innerHTML = cells.join('');
  }

  function copyReviewText() {
    copyText(buildReviewText());
    showHint('复盘文本已复制，粘贴给 AI 就能生成完整周复盘 ✨');
  }

  function buildReviewText() {
    var b = weekBounds();
    var start = dateFromStr(b.start);
    var end = dateFromStr(b.end);
    var range = (start.getMonth() + 1) + '月' + start.getDate() + '日 - ' + (end.getMonth() + 1) + '月' + end.getDate() + '日';
    var weekTasks = data.tasks.filter(function (t) {
      return t.date >= b.start && t.date <= b.end && t.status !== 'skipped';
    });
    var done = weekTasks.filter(function (t) { return t.status === 'completed'; }).length;
    var rate = weekTasks.length ? Math.round(done / weekTasks.length * 100) : 0;
    var minutes = weekStudyMinutes();
    var si = streakInfo();
    var dueMist = data.mistakes.filter(isMistakeDue).length;
    var reviewTotal = 0;
    var reviewCorrect = 0;
    data.mistakes.forEach(function (m) {
      (m.review_history || []).forEach(function (h) {
        if (!h.date || h.date < b.start || h.date > b.end) return;
        reviewTotal += 1;
        if (h.result === 'correct') reviewCorrect += 1;
      });
    });
    var lines = [
      '【本周学习复盘】' + range,
      '- 任务完成率：' + rate + '%（完成 ' + done + '/' + weekTasks.length + '）',
      '- 学习时长：' + (minutes / 60).toFixed(1) + ' 小时',
      '- 连续打卡：' + si.days + ' 天',
      '- 错题复习：' + (reviewTotal ? '共 ' + reviewTotal + ' 次，正确率 ' + Math.round(reviewCorrect / reviewTotal * 100) + '%' : '本周还没有复习记录'),
      '- 到期未复习错题：' + dueMist + ' 道',
      '',
      '请根据以上数据，帮我分析本周学习情况，并给出下周的学习建议（保持简洁）。'
    ];
    return lines.join('\n');
  }

  /* ---------------- 数据管理：脱敏导出 / 导入 / 本地备份 ---------------- */
  var BACKUP_KEY = 'learning_coach_backup_v1';
  var pendingImport = null;

  function countReviews() {
    var n = 0;
    data.mistakes.forEach(function (m) { n += (m.review_history || []).length; });
    return n;
  }

  // 导出：默认剔除 settings.api_key，只有勾选"包含本地配置"才带出
  function buildExportData(includeSettings) {
    var copy = JSON.parse(JSON.stringify(data));
    if (!includeSettings && copy.settings) delete copy.settings.api_key;
    return copy;
  }

  function copyExport() {
    var cb = $('export-include-settings');
    var include = cb ? cb.checked : false;
    copyText(JSON.stringify(buildExportData(include), null, 2));
    showHint(include ? '已复制完整数据（包含 API Key 等配置），请妥善保管，不要发给他人！' : '已复制导出的 JSON（默认不含 API Key）', 3600);
  }

  function downloadExport() {
    var cb = $('export-include-settings');
    var include = cb ? cb.checked : false;
    var text = JSON.stringify(buildExportData(include), null, 2);
    // file:// 或受限环境下可能没有 Blob 下载能力，退化为复制
    if (typeof window.Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      copyText(text);
      showHint('当前环境不支持下载文件，已改为复制 JSON' + (include ? '（含配置）' : '（不含 API Key）'), 3600);
      return;
    }
    try {
      var blob = new Blob([text], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = '学习数据备份-' + todayStr() + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showHint('已开始下载 .json 备份文件' + (include ? '（含配置，请妥善保管）' : '（不含 API Key）'), 3600);
    } catch (err) {
      copyText(text);
      showHint('下载失败，已改为复制 JSON：' + (err && err.message ? err.message : err), 3600);
    }
  }

  // 本地备份：同一浏览器内的应急副本，永远不带 API Key
  function backupNow(silent) {
    try {
      var copy = JSON.parse(JSON.stringify(data));
      if (copy.settings) delete copy.settings.api_key;
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ saved_at: nowISO(), data: copy }));
      renderBackupInfo();
      if (!silent) showHint('已备份到本浏览器（不含 API Key）');
      return true;
    } catch (err) {
      if (!silent) showHint('备份失败：' + (err && err.message ? err.message : err), 4200);
      return false;
    }
  }

  function renderBackupInfo() {
    var el = $('backup-info');
    if (!el) return;
    var raw = null;
    try { raw = localStorage.getItem(BACKUP_KEY); } catch (e) { raw = null; }
    if (!raw) { el.textContent = '还没有本地备份。点「立即备份」创建一份应急副本。'; return; }
    try {
      var obj = JSON.parse(raw);
      var t = obj && obj.data ? obj.data.tasks : null;
      var m = obj && obj.data ? obj.data.mistakes : null;
      if (!Array.isArray(t) || !Array.isArray(m)) { el.textContent = '本地备份数据异常，请重新备份。'; return; }
      var when = obj.saved_at ? String(obj.saved_at).slice(0, 16).replace('T', ' ') : '未知时间';
      el.textContent = '最近备份：' + when + ' · ' + t.length + ' 个任务、' + m.length + ' 道错题';
    } catch (err) {
      el.textContent = '本地备份读取失败，请重新备份。';
    }
  }

  function restoreBackup() {
    var raw = null;
    try { raw = localStorage.getItem(BACKUP_KEY); } catch (e) { raw = null; }
    if (!raw) { showHint('还没有本地备份，无法恢复'); return; }
    var obj = null;
    try { obj = JSON.parse(raw); } catch (e) { obj = null; }
    if (!obj || !obj.data || !Array.isArray(obj.data.tasks) || !Array.isArray(obj.data.mistakes)) {
      showHint('备份数据损坏，无法恢复（现有数据不受影响）', 4200);
      return;
    }
    if (!window.confirm('确定恢复最近一次备份吗？当前数据会被备份内容覆盖。')) return;
    var tasks = obj.data.tasks.length;
    var mistakes = obj.data.mistakes.length;
    var ok = commit(function () {
      data = normalize(obj.data);
      if (data.settings) delete data.settings.api_key; // 恢复备份同样不恢复 Key
    });
    if (!ok) return;
    closeModals();
    showHint('已恢复最近备份：' + tasks + ' 个任务、' + mistakes + ' 道错题');
  }

  // 导入：先校验是"学习数据备份"，通过才允许替换；失败不动现有数据
  function parseImportText(text) {
    var res = parseJsonCandidates(String(text == null ? '' : text).trim());
    if (!res.ok) return { error: '没找到有效的 JSON，请检查内容，原文已保留在输入框。' };
    var obj = res.value;
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return { error: '内容不是学习数据备份对象。' };
    if (obj.version === undefined) return { error: '不是有效的学习数据备份：缺少 version 字段。' };
    if (!Array.isArray(obj.tasks) && !Array.isArray(obj.mistakes)) return { error: '不是有效的学习数据备份：缺少 tasks / mistakes 字段。' };
    var warn = '';
    if (Number(obj.version) > DATA_VERSION) warn = '备份版本 v' + obj.version + ' 高于当前 v' + DATA_VERSION + '，导入后新字段可能丢失。';
    return { ok: true, obj: obj, warn: warn, tasks: (obj.tasks || []).length, mistakes: (obj.mistakes || []).length, version: obj.version };
  }

  function applyImportPreview(text) {
    var res = parseImportText(text);
    var errEl = $('import-error');
    var prev = $('import-preview');
    var runBtn = $('btn-import-run');
    if (!res.ok) {
      pendingImport = null;
      if (errEl) errEl.textContent = res.error;
      if (prev) prev.style.display = 'none';
      if (runBtn) runBtn.disabled = true;
      return;
    }
    pendingImport = normalize(res.obj);
    if (pendingImport.settings) delete pendingImport.settings.api_key; // 导入不自动恢复 API Key
    if (errEl) errEl.textContent = '';
    if (prev) {
      prev.style.display = 'block';
      prev.innerHTML = '<div class="tip" style="background: #f3f1ff">将导入 <b>' + res.tasks + '</b> 个任务、<b>' + res.mistakes + '</b> 道错题（备份版本 v' + res.version + '）' + (res.warn ? '<br />⚠️ ' + escapeHtml(res.warn) : '') + '</div>';
    }
    if (runBtn) runBtn.disabled = false;
  }

  function runImport() {
    if (!pendingImport) return;
    var tasks = pendingImport.tasks.length;
    var mistakes = pendingImport.mistakes.length;
    backupNow(true); // 导入前自动备份当前数据，出问题也能回退
    var ok = commit(function () {
      data = pendingImport;
      pendingImport = null;
      migrateStudyLogs(); // 老版本备份里时长记在任务上，导入后补齐学习日志
    });
    if (!ok) return;
    closeModals();
    showHint('导入成功：' + tasks + ' 个任务、' + mistakes + ' 道错题。API Key 不会随导入恢复。', 3600);
  }

  function openDataModal() {
    var cb = $('export-include-settings');
    if (cb) cb.checked = false;
    var warn = $('export-warning');
    if (warn) warn.style.display = 'none';
    var err = $('export-error');
    if (err) err.textContent = '';
    var stats = $('export-stats');
    if (stats) stats.textContent = '任务 ' + data.tasks.length + ' 个 · 错题 ' + data.mistakes.length + ' 道 · 复习记录 ' + countReviews() + ' 次 · 学习日志 ' + data.study_logs.length + ' 条 · 复盘笔记 ' + data.reviews.length + ' 篇';
    renderBackupInfo();
    openModal('modal-data');
  }

  function openImportModal() {
    pendingImport = null;
    var area = $('import-area');
    if (area) area.value = '';
    var file = $('import-file');
    if (file && file.value !== undefined) file.value = '';
    var prev = $('import-preview');
    if (prev) { prev.style.display = 'none'; prev.innerHTML = ''; }
    var err = $('import-error');
    if (err) err.textContent = '';
    var runBtn = $('btn-import-run');
    if (runBtn) runBtn.disabled = true;
    openModal('modal-import');
  }

  /* ---------------- 设置页：主题色与偏好落盘 ---------------- */
  var THEME_COLORS = {
    purple: { primary: '#6d5ef0', p2: '#9282ff', soft: '#efeafe', dark: '#5a4bd6', label: '紫色' },
    blue:   { primary: '#4aa3ff', p2: '#7ec2ff', soft: '#e6f2ff', dark: '#3a8ae0', label: '蓝色' },
    green:  { primary: '#22c99b', p2: '#57dcb4', soft: '#e3faf2', dark: '#1ba982', label: '绿色' },
    pink:   { primary: '#e2607a', p2: '#f49ab0', soft: '#fdeaf0', dark: '#c94a64', label: '粉色' },
    orange: { primary: '#ff9f43', p2: '#ffc178', soft: '#fff2e0', dark: '#e0862e', label: '橙色' }
  };

  // 主题色通过 CSS 变量下发：主按钮、进度条、激活态导航等关键渐变都引用 var(--primary)
  function applyTheme(name) {
    var t = THEME_COLORS[name] || THEME_COLORS.purple;
    var root = document.documentElement;
    if (!root || !root.style || !root.style.setProperty) return;
    root.style.setProperty('--primary', t.primary);
    root.style.setProperty('--primary-2', t.p2);
    root.style.setProperty('--primary-soft', t.soft);
    root.style.setProperty('--primary-dark', t.dark);
    document.querySelectorAll('[data-theme]').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-theme') === name);
    });
  }

  function renderSettingsPrefs() {
    applyTheme(typeof data.settings.theme === 'string' ? data.settings.theme : 'purple');
    var remind = $('pref-remind');
    if (remind) remind.value = data.settings.pref_remind || '20:00';
    var reviewDay = $('pref-review-day');
    if (reviewDay) reviewDay.value = data.settings.pref_review_day || '周日';
  }

  function setTheme(name) {
    if (!THEME_COLORS[name]) return;
    if (commit(function () { data.settings.theme = name; })) {
      showHint('主题色已切换为' + THEME_COLORS[name].label + '，刷新后依然生效');
    }
  }

  /* ---------------- 第十一阶段：API 直连准备 + AI 长期记忆 ---------------- */
  // 汇总长期学习画像：桥接每次复制的提示词/反馈都会带上，让 AI 在无状态对话里也能"记住"用户
  function buildMemoryLines() {
    var L = [];
    var dates = {};
    var totalMin = 0;
    var last4 = 0;
    var cut = addDays(todayStr(), -28);
    data.study_logs.forEach(function (lg) {
      dates[lg.date] = 1;
      totalMin += parseInt(lg.study_minutes, 10) || 0;
      if (lg.date >= cut) last4 += parseInt(lg.study_minutes, 10) || 0;
    });
    L.push('累计学习 ' + Object.keys(dates).length + ' 天，共 ' + (totalMin / 60).toFixed(1) + ' 小时；近 4 周约 ' + (last4 / 60).toFixed(1) + ' 小时');
    L.push('最长连续打卡 ' + longestStreak() + ' 天');
    var subjMin = {};
    data.study_logs.forEach(function (lg) {
      var tk = data.tasks.filter(function (x) { return x.id === lg.task_id; })[0];
      var s = (tk && tk.subject) || '未分类';
      subjMin[s] = (subjMin[s] || 0) + (parseInt(lg.study_minutes, 10) || 0);
    });
    var topSubj = Object.keys(subjMin).sort(function (a, b) { return subjMin[b] - subjMin[a]; }).slice(0, 3);
    if (topSubj.length) {
      L.push('投入最多的科目：' + topSubj.map(function (s) { return s + ' ' + (subjMin[s] / 60).toFixed(1) + ' 小时'; }).join('、'));
    }
    var kpCount = {};
    data.mistakes.forEach(function (m) {
      (m.knowledge_points || []).forEach(function (k) { kpCount[k] = (kpCount[k] || 0) + 1; });
    });
    var kpTop = Object.keys(kpCount).sort(function (a, b) { return kpCount[b] - kpCount[a]; }).slice(0, 3);
    if (kpTop.length) {
      L.push('高频错误知识点：' + kpTop.map(function (k) { return k + '（' + kpCount[k] + ' 次）'; }).join('、'));
    }
    var diff = { too_hard: 0, too_easy: 0, not_enough_time: 0 };
    data.tasks.forEach(function (t2) {
      if (t2.difficulty_feedback && diff[t2.difficulty_feedback] !== undefined) diff[t2.difficulty_feedback] += 1;
    });
    if (diff.too_hard + diff.too_easy + diff.not_enough_time > 0) {
      L.push('难度反馈累计：太难 ' + diff.too_hard + ' 次、太简单 ' + diff.too_easy + ' 次、时间不够 ' + diff.not_enough_time + ' 次');
    }
    if (!L.length) L.push('（还没有足够的学习记录，先完成几天的任务吧）');
    return L;
  }

  function renderMemoryPreview() {
    var box = $('ai-memory-preview');
    if (!box) return;
    box.innerHTML = buildMemoryLines().map(escapeHtml).join('<br>');
  }

  // 错误分类：把 HTTP 状态码翻译成用户能看懂、能自己动手解决的原因
  function classifyApiError(status) {
    if (status === 401) return '认证失败（401）：API Key 无效或已过期，请到 DeepSeek 开放平台核对后重新保存。';
    if (status === 403) return '拒绝访问（403）：Key 无权限或账号被限制，请确认账号余额与状态。';
    if (status === 404) return '接口或模型不存在（404）：请确认模型名称使用 deepseek-chat。';
    if (status === 400) return '请求参数错误（400）：与 Key 通常无关，可稍后重试。';
    if (status === 429) return '请求过于频繁（429）：触发限流，请稍后再试。';
    return '服务异常（HTTP ' + status + '）：服务端暂时不可用，请稍后再试。';
  }

  function setApiTestUI(resultText, detailText, kind) {
    var res = $('api-test-result');
    if (res) res.textContent = resultText;
    var detail = $('api-test-detail');
    if (!detail) return;
    if (detailText) {
      detail.textContent = detailText;
      detail.style.display = 'block';
      detail.style.color = kind === 'ok' ? '#1ba982' : '#e2607a';
    } else {
      detail.textContent = '';
      detail.style.display = 'none';
    }
  }

  // 最小连接验证：发一次 max_tokens=1 的请求（费用约万分之几厘），不生成内容、不自动重试
  function apiTest() {
    var key = String(data.settings.api_key || '').trim();
    var errEl = $('api-key-error');
    if (!key) {
      showHint('请先填写并保存 API Key');
      if (errEl) { errEl.textContent = '请先保存 API Key 再测试。'; errEl.style.display = 'block'; }
      return;
    }
    if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }
    setApiTestUI('测试中…', '', '');
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 15000);
    fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: '连接测试，请只回复：ok' }], max_tokens: 1, stream: false }),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (resp) {
      clearTimeout(timer);
      if (resp.ok) {
        commit(function () { data.settings.api_test_result = { ok: true, code: resp.status, at: nowISO() }; });
        setApiTestUI('✅ 连接成功', 'Key 有效，DeepSeek API 可用（HTTP ' + resp.status + '）。当前仍是桥接模式，不会自动生成。', 'ok');
      } else {
        commit(function () { data.settings.api_test_result = { ok: false, code: resp.status, at: nowISO() }; });
        setApiTestUI('❌ 连接失败', classifyApiError(resp.status), 'err');
      }
    }).catch(function (e) {
      clearTimeout(timer);
      commit(function () { data.settings.api_test_result = { ok: false, code: 0, at: nowISO() }; });
      var aborted = e && e.name === 'AbortError';
      setApiTestUI('❌ 连接失败', aborted
        ? '请求超时（15 秒）：网络很慢或接口无响应，请稍后再试。'
        : '网络层错误：无法访问 api.deepseek.com。请检查网络；若用 file:// 打开本页且失败，可换 Chrome 或改用 https 页面再试。', 'err');
    });
  }

  function renderApiState() {
    renderMemoryPreview();
    var res = $('api-test-result');
    if (!res) return;
    var r = data.settings.api_test_result;
    if (r && r.ok) res.textContent = '✅ 上次测试通过（' + String(r.at || '').slice(0, 10) + '）';
    else if (r) res.textContent = '❌ 上次测试失败（' + String(r.at || '').slice(0, 10) + '）';
    else res.textContent = '未测试';
  }

  /* ---------------- 第十二阶段：AI 自动生成任务（达标后开放） ---------------- */
  // 达标检测（AGENTS.md 5.5）：连续稳定使用满 4 周 + 学习指标确有改善，全部本地计算
  function aiGate() {
    var checks = [];
    var t = todayStr();
    var cut28 = addDays(t, -28);
    var firstDate = '';
    var dates = {};
    var totalDays = 0;
    data.study_logs.forEach(function (lg) {
      if (lg.date > t) return; // 未来日期不参与统计
      if (!firstDate || lg.date < firstDate) firstDate = lg.date;
      if (!dates[lg.date]) { dates[lg.date] = 1; totalDays += 1; }
    });
    var daysSinceFirst = firstDate ? Math.round((new Date(t + 'T00:00:00') - new Date(firstDate + 'T00:00:00')) / 86400000) : 0;
    var week4Ok = daysSinceFirst >= 28 && totalDays >= 20;
    checks.push({
      label: '连续稳定使用满 4 周',
      done: week4Ok,
      detail: firstDate ? ('首次学习 ' + firstDate + '（距今 ' + daysSinceFirst + ' 天），累计学习 ' + totalDays + ' 天') : '还没有学习记录'
    });
    var cut14 = addDays(t, -14);
    var rate = function (from, to) {
      var done = 0; var total = 0;
      data.tasks.forEach(function (x) {
        if (x.date >= from && x.date < to && x.status !== 'skipped') { total += 1; if (x.status === 'completed') done += 1; }
      });
      return total ? Math.round(done * 100 / total) : null;
    };
    var rRecent = rate(cut14, addDays(t, 1));
    var rPrev = rate(cut28, cut14);
    var mistRecent = 0; var mistPrev = 0;
    data.mistakes.forEach(function (m) {
      (m.review_history || []).forEach(function (h) {
        if (h.date >= cut14 && h.date <= t) mistRecent += 1;
        else if (h.date >= cut28 && h.date < cut14) mistPrev += 1;
      });
    });
    var rev = function (from, to) {
      var n = 0;
      data.reviews.forEach(function (r) {
        if (r.period !== 'weekly') return;
        var d = localDateOfISO(r.created_at || '');
        if (d >= from && d < to) n += 1;
      });
      return n;
    };
    var improved = false;
    var detail = '';
    if (rRecent !== null && rPrev !== null) {
      if (rRecent >= rPrev) { improved = true; detail = '近两周任务完成率 ' + rRecent + '% ≥ 前两周 ' + rPrev + '%'; }
      else detail = '近两周任务完成率 ' + rRecent + '% < 前两周 ' + rPrev + '%';
    } else if (rRecent !== null) {
      improved = true; detail = '近两周任务完成率 ' + rRecent + '%（早期无对比数据，按改善计）';
    } else {
      detail = '近两周没有可统计的完成任务';
    }
    if (!improved && mistRecent > mistPrev) { improved = true; detail = '近两周错题复习 ' + mistRecent + ' 次，多于前两周 ' + mistPrev + ' 次'; }
    if (!improved && rev(cut14, addDays(t, 1)) > rev(cut28, cut14)) { improved = true; detail = '近两周复盘笔记 ' + rev(cut14, addDays(t, 1)) + ' 篇，多于前两周 ' + rev(cut28, cut14) + ' 篇'; }
    checks.push({ label: '学习指标确有改善', done: improved, detail: detail });
    return { ready: checks.every(function (c) { return c.done; }), checks: checks };
  }

  function renderAiGate() {
    var btn = $('btn-ai-gen');
    var note = $('ai-gate-note');
    if (!btn || !note) return;
    var g = aiGate();
    if (g.ready) {
      note.textContent = '✅ 已满足 4 周稳定使用标准，可一键生成今天任务';
    } else {
      note.textContent = '🔒 AI 生成暂未开放（AGENTS.md 5.5 达标门槛）：' + g.checks.filter(function (c) { return !c.done; }).map(function (c) { return c.label + '（' + c.detail + '）'; }).join('；');
    }
  }

  var aiGenBusy = false;
  var aiGenLastRaw = '';
  var aiGenLastTasks = null;

  function aiGenShow(section) {
    ['ai-gen-intro', 'ai-gen-working', 'ai-gen-error-box', 'ai-gen-preview-box'].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.style.display = id === section ? (id === 'ai-gen-intro' ? '' : 'block') : 'none';
    });
  }

  function openAiGenModal() {
    var g = aiGate();
    var intro = $('ai-gen-intro');
    var startBtn = $('btn-ai-gen-start');
    if (!g.ready) {
      if (intro) {
        intro.innerHTML = '<div class="modal-tip">🔒 暂未达标，不能自动生成。达标要求（AGENTS.md 5.5）：' + g.checks.map(function (c) {
          return '<br>- ' + escapeHtml(c.label) + '：' + (c.done ? '✅ 已达标' : '❌ ' + escapeHtml(c.detail));
        }).join('') + '</div>';
      }
      if (startBtn) startBtn.style.display = 'none';
    } else {
      if (intro) {
        intro.innerHTML = '<div class="modal-tip">将发送你的学习档案与长期记忆给 DeepSeek，一次生成约产生 0.001-0.01 元费用；请先到设置页确认 Key 已保存并通过连接测试。</div>';
      }
      if (startBtn) startBtn.style.display = '';
    }
    aiGenShow('ai-gen-intro');
    openModal('modal-ai-gen');
    if (g.ready && !String(data.settings.api_key || '').trim()) showHint('还没保存 API Key：先去设置页保存');
  }

  function aiGenFail(msg) {
    var err = $('ai-gen-error');
    if (err) err.textContent = msg;
    aiGenShow('ai-gen-error-box');
  }

  // 直连生成：只重试 429（限流）两次指数退避，其他错误立即分类显示；生成期间禁用按钮防重复扣费
  function aiGenerate() {
    var key = String(data.settings.api_key || '').trim();
    if (!key) { showHint('请先到设置页保存 API Key'); return; }
    if (aiGenBusy) return;
    aiGenBusy = true;
    aiGenLastRaw = '';
    aiGenLastTasks = null;
    var startBtn = $('btn-ai-gen-start');
    if (startBtn) startBtn.disabled = true;
    aiGenShow('ai-gen-working');
    var statusEl = $('ai-gen-status');
    if (statusEl) statusEl.textContent = '正在请求 DeepSeek，一般 10-30 秒，请稍候…';
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);
    function attempt(tryNo) {
      fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [{ role: 'user', content: buildPromptText() }],
          max_tokens: 2000,
          stream: false
        }),
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (resp) {
        if (resp.status === 429 && tryNo < 3) {
          if (statusEl) statusEl.textContent = '触发限流（429），第 ' + tryNo + ' 次重试中…';
          setTimeout(function () { attempt(tryNo + 1); }, tryNo === 1 ? 1500 : 3000);
          return;
        }
        return resp.json().then(function (body) { return { resp: resp, body: body }; }).catch(function () { return { resp: resp, body: null }; });
      }).then(function (r) {
        if (!r) return; // 限流重试分支
        clearTimeout(timer);
        aiGenBusy = false;
        if (startBtn) startBtn.disabled = false;
        if (!r.resp.ok) {
          var msg = classifyApiError(r.resp.status);
          if (r.body && r.body.error && r.body.error.message) msg += '（' + r.body.error.message + '）';
          aiGenFail(msg);
          return;
        }
        var content = r.body && r.body.choices && r.body.choices[0] && r.body.choices[0].message ? r.body.choices[0].message.content : '';
        aiGenLastRaw = String(content || '');
        // AI 生成要求 JSON 输出（提示词里已约定格式），这里用严格解析：
        // 自然语言返回不硬凑任务，走「复制原始返回 / 手动粘贴导入 / 重试」三出口
        var parsed = parseJsonCandidates(aiGenLastRaw);
        if (!parsed.ok) {
          aiGenFail('生成成功，但返回内容不是 JSON 任务列表，无法解析：' + parsed.reason);
          return;
        }
        var tasks = tasksFromJson(parsed.value);
        if (!tasks || !tasks.length) {
          aiGenFail('生成成功，但返回内容里没有可用的任务。');
          return;
        }
        aiGenLastTasks = tasks;
        var preview = $('ai-gen-preview');
        if (preview) {
          preview.innerHTML = '生成成功，解析出 <b>' + aiGenLastTasks.length + '</b> 个任务：<br>' + aiGenLastTasks.map(function (x) {
            return '- ' + escapeHtml(x.title) + '（' + escapeHtml(x.subject || '未分类') + ' · ' + (x.estimated_minutes || 30) + ' 分钟）';
          }).join('<br>');
        }
        var importBtn = $('btn-ai-gen-import');
        if (importBtn) importBtn.textContent = '导入这 ' + aiGenLastTasks.length + ' 个任务';
        aiGenShow('ai-gen-preview-box');
      }).catch(function (e) {
        clearTimeout(timer);
        aiGenBusy = false;
        if (startBtn) startBtn.disabled = false;
        var aborted = e && e.name === 'AbortError';
        aiGenFail(aborted ? '请求超时（30 秒）：网络很慢或接口无响应，请稍后重试。' : '网络层错误：无法访问 api.deepseek.com，请检查网络后重试。');
      });
    }
    attempt(1);
  }

  /* ---------------- 导航 / 弹窗 / 日期 ---------------- */
  var PAGE_NAMES = ['today', 'plan', 'mistake', 'review', 'mine', 'settings'];

  function go(name) {
    if (PAGE_NAMES.indexOf(name) < 0) name = 'today';
    document.querySelectorAll('section.page').forEach(function (p) {
      p.classList.toggle('active', p.id === 'page-' + name);
    });
    // 手机底栏没有"设置"，从我的页进入设置时高亮"我的"
    var tabName = name === 'settings' ? 'mine' : name;
    document.querySelectorAll('.snav-item').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-nav') === name);
    });
    document.querySelectorAll('.tab').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-nav') === tabName);
    });
    window.scrollTo(0, 0);
  }

  function openModal(id) {
    closeModals();
    var m = $(id);
    if (!m) return;
    m.classList.add('show');
    m.setAttribute('aria-hidden', 'false');
  }

  function closeModals() {
    document.querySelectorAll('.modal-mask.show').forEach(function (m) {
      m.classList.remove('show');
      m.setAttribute('aria-hidden', 'true');
    });
  }

  function fillDates() {
    var d = new Date();
    var week = ['日', '一', '二', '三', '四', '五', '六'];
    var text = d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 星期' + week[d.getDay()];
    document.querySelectorAll('[data-today]').forEach(function (el) { el.textContent = text; });

    var b = weekBounds();
    var start = dateFromStr(b.start);
    var end = dateFromStr(b.end);
    var range = (start.getMonth() + 1) + '月' + start.getDate() + '日 - ' + (end.getMonth() + 1) + '月' + end.getDate() + '日';
    document.querySelectorAll('[data-week-range]').forEach(function (el) { el.textContent = range; });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindClicks() {
    document.addEventListener('click', function (e) {
      var target = e.target;
      if (!target || !target.closest) return;

      var nav = target.closest('[data-nav]');
      if (nav) {
        e.preventDefault();
        go(nav.getAttribute('data-nav'));
        return;
      }

      var open = target.closest('[data-open]');
      if (open) {
        e.preventDefault();
        var openId = open.getAttribute('data-open');
        // 学习资料/错题弹窗要先把当前数据填进表单；粘贴导入要先重置预览；其他弹窗直接打开
        if (openId === 'modal-profile') openProfileModal();
        else if (openId === 'modal-paste') openPasteModal();
        else if (openId === 'modal-mistake') openMistakeModal();
        else if (openId === 'modal-data') openDataModal();
        else if (openId === 'modal-import') openImportModal();
        else openModal(openId);
        return;
      }

      var close = target.closest('[data-close]');
      if (close) {
        e.preventDefault();
        closeModals();
        return;
      }

      var mistSub = target.closest('[data-mist-subject]');
      if (mistSub) {
        e.preventDefault();
        mistFilterSubject = mistSub.getAttribute('data-mist-subject');
        renderMistakes();
        return;
      }

      var mistM = target.closest('[data-mist-mastery]');
      if (mistM) {
        e.preventDefault();
        mistMasteryFilter = mistM.getAttribute('data-mist-mastery');
        renderMistakes();
        return;
      }

      var themeSw = target.closest('[data-theme]');
      if (themeSw) {
        e.preventDefault();
        setTheme(themeSw.getAttribute('data-theme'));
        return;
      }

      var calNav = target.closest('[data-cal-nav]');
      if (calNav) {
        e.preventDefault();
        var base2 = calMonth || new Date();
        var delta = calNav.getAttribute('data-cal-nav') === 'next' ? 1 : -1;
        calMonth = new Date(base2.getFullYear(), base2.getMonth() + delta, 1);
        renderCalendar();
        return;
      }

      var act = target.closest('[data-act]');
      if (act) {
        e.preventDefault();
        var actName = act.getAttribute('data-act');
        var actId = act.getAttribute('data-id');
        // 错题操作、计划排期与任务操作分开处理，避免一个函数越来越长
        if (actName.indexOf('mist-') === 0) handleMistakeAction(actName, actId);
        else if (actName === 'plan-generate') planGenerate();
        else if (actName === 'copy-review') copyReviewText();
        else handleTaskAction(actName, actId);
        return;
      }

      var hint = target.closest('[data-hint]');
      if (hint) {
        showHint(hint.getAttribute('data-hint'));
        return;
      }

      if (target.classList && target.classList.contains('modal-mask')) closeModals();
    });

    var saveTaskBtn = $('btn-save-task');
    if (saveTaskBtn) saveTaskBtn.addEventListener('click', saveTask);

    var saveLogBtn = $('btn-save-log');
    if (saveLogBtn) saveLogBtn.addEventListener('click', saveLog);
    var saveReviewBtn = $('btn-save-review');
    if (saveReviewBtn) saveReviewBtn.addEventListener('click', saveReviewNote);

    var saveProfileBtn = $('btn-save-profile');
    if (saveProfileBtn) saveProfileBtn.addEventListener('click', saveProfile);

    var saveMistakeBtn = $('btn-save-mistake');
    if (saveMistakeBtn) saveMistakeBtn.addEventListener('click', saveMistake);

    // 剪贴板桥接按钮
    var parseBtn = $('btn-parse-paste');
    if (parseBtn) parseBtn.addEventListener('click', parsePaste);

    var importBtn = $('btn-confirm-import');
    if (importBtn) importBtn.addEventListener('click', confirmImport);

    var copyRawBtn = $('btn-copy-raw');
    if (copyRawBtn) copyRawBtn.addEventListener('click', copyRaw);

    var copyFeedbackBtn = $('btn-copy-feedback');
    if (copyFeedbackBtn) copyFeedbackBtn.addEventListener('click', function () { copyText(buildFeedbackText()); });

    var copyFeedbackModalBtn = $('btn-copy-feedback-modal');
    if (copyFeedbackModalBtn) copyFeedbackModalBtn.addEventListener('click', function () { copyText(buildFeedbackText()); });
    var copyPromptBtn = $('btn-copy-prompt');
    if (copyPromptBtn) copyPromptBtn.addEventListener('click', function () { copyText(buildPromptText()); });
    var copyPromptTodayBtn = $('btn-copy-prompt-today');
    if (copyPromptTodayBtn) copyPromptTodayBtn.addEventListener('click', function () { copyText(buildPromptText()); });

    // 打卡弹窗的难度反馈 chips：点选只改样式和 logDiff，真正的写入在保存打卡时做
    DIFF_IDS.forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener('click', function () {
        logDiff = el.getAttribute('data-diff') || '';
        DIFF_IDS.forEach(function (i2) { var x = $(i2); if (x) x.classList.remove('active'); });
        el.classList.add('active');
      });
    });
    var exportCopyBtn = $('btn-export-copy');
    if (exportCopyBtn) exportCopyBtn.addEventListener('click', copyExport);
    var exportDlBtn = $('btn-export-download');
    if (exportDlBtn) exportDlBtn.addEventListener('click', downloadExport);
    var backupNowBtn = $('btn-backup-now');
    if (backupNowBtn) backupNowBtn.addEventListener('click', function () { backupNow(false); });
    var backupRestoreBtn = $('btn-backup-restore');
    if (backupRestoreBtn) backupRestoreBtn.addEventListener('click', restoreBackup);
    var importParseBtn = $('btn-import-parse');
    if (importParseBtn) importParseBtn.addEventListener('click', function () {
      var area = $('import-area');
      applyImportPreview(area ? area.value : '');
    });
    var importRunBtn = $('btn-import-run');
    if (importRunBtn) importRunBtn.addEventListener('click', runImport);
    var importFileEl = $('import-file');
    if (importFileEl) importFileEl.addEventListener('change', function () {
      var f = importFileEl.files && importFileEl.files[0];
      if (!f) return;
      if (typeof FileReader === 'undefined') { showHint('当前环境不支持读取文件，请直接把 JSON 粘贴进输入框'); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var area = $('import-area');
        if (area) area.value = String(reader.result || '');
        applyImportPreview(area ? area.value : '');
      };
      reader.readAsText(f, 'utf-8');
    });
    var exportSettingsCb = $('export-include-settings');
    if (exportSettingsCb) exportSettingsCb.addEventListener('change', function () {
      var warn = $('export-warning');
      if (warn) warn.style.display = exportSettingsCb.checked ? 'block' : 'none';
    });
    var remindSel = $('pref-remind');
    if (remindSel) remindSel.addEventListener('change', function () {
      commit(function () { data.settings.pref_remind = remindSel.value; });
      showHint('每日提醒时间已保存：' + remindSel.value);
    });
    var reviewDaySel = $('pref-review-day');
    if (reviewDaySel) reviewDaySel.addEventListener('change', function () {
      commit(function () { data.settings.pref_review_day = reviewDaySel.value; });
      showHint('每周复盘日已保存：' + reviewDaySel.value);
    });
    var btnApiTest = $('btn-api-test');
    if (btnApiTest) btnApiTest.addEventListener('click', apiTest);
    var btnSaveKey = $('btn-save-key');
    if (btnSaveKey) btnSaveKey.addEventListener('click', function () {
      var keyInput = $('api-key-input');
      var errEl = $('api-key-error');
      var v = keyInput ? keyInput.value.trim() : '';
      if (!v) {
        if (errEl) { errEl.textContent = '请输入 API Key；想清除请点「清除」。'; errEl.style.display = 'block'; }
        return;
      }
      commit(function () { data.settings.api_key = v; data.settings.api_test_result = null; });
      keyInput.value = '';
      if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }
      renderApiState();
      showHint('API Key 已保存（仅保存在这台设备的浏览器里，导出数据默认不含）');
    });
    var btnClearKey = $('btn-clear-key');
    if (btnClearKey) btnClearKey.addEventListener('click', function () {
      commit(function () { data.settings.api_key = ''; data.settings.api_test_result = null; });
      var keyInput = $('api-key-input');
      if (keyInput) keyInput.value = '';
      var errEl = $('api-key-error');
      if (errEl) { errEl.textContent = ''; errEl.style.display = 'none'; }
      renderApiState();
      showHint('API Key 已清除');
    });
    var btnAiGen = $('btn-ai-gen');
    if (btnAiGen) btnAiGen.addEventListener('click', openAiGenModal);
    var btnAiGenStart = $('btn-ai-gen-start');
    if (btnAiGenStart) btnAiGenStart.addEventListener('click', aiGenerate);
    var btnAiGenRetry = $('btn-ai-gen-retry');
    if (btnAiGenRetry) btnAiGenRetry.addEventListener('click', aiGenerate);
    var btnAiGenRaw = $('btn-ai-gen-raw');
    if (btnAiGenRaw) btnAiGenRaw.addEventListener('click', function () {
      if (!aiGenLastRaw) { showHint('没有原始返回内容'); return; }
      copyText(aiGenLastRaw);
    });
    var btnAiGenManual = $('btn-ai-gen-manual');
    if (btnAiGenManual) btnAiGenManual.addEventListener('click', function () {
      closeModals();
      openPasteModal();
    });
    var btnAiGenImport = $('btn-ai-gen-import');
    if (btnAiGenImport) btnAiGenImport.addEventListener('click', function () {
      if (!aiGenLastTasks || !aiGenLastTasks.length) return;
      var cnt = aiGenLastTasks.length;
      if (commit(function () {
        aiGenLastTasks.forEach(function (x) {
          data.tasks.push(fixTask({
            title: x.title, subject: x.subject, type: x.type,
            date: todayStr(), estimated_minutes: x.estimated_minutes,
            priority: x.priority, note: x.note
          }));
        });
      })) {
        closeModals();
        showHint('已导入 ' + cnt + ' 个 AI 生成的任务');
      }
    });

    var pasteArea = $('paste-area-text');
    if (pasteArea) pasteArea.addEventListener('input', updatePasteCount);

    // 输入框里按回车直接保存（多行备注除外）
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      if (e.target && e.target.tagName === 'TEXTAREA') return;
      if (e.target && (e.target.id === 'btn-save-task' || e.target.id === 'btn-save-log' || e.target.id === 'btn-save-profile' || e.target.id === 'btn-save-mistake')) return;

      var actions = { 'modal-task': saveTask, 'modal-log': saveLog, 'modal-profile': saveProfile, 'modal-mistake': saveMistake };
      Object.keys(actions).forEach(function (id) {
        var m = $(id);
        if (m && m.classList.contains('show') && e.target.closest && e.target.closest('#' + id)) {
          e.preventDefault();
          actions[id]();
        }
      });
    });
  }

  function init() {
    loadData();
    bindClicks();
    fillDates();
    renderAll();
    go('today');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
