const state = {
  activeModule: 'potg',
  status: null,
  settings: null,
  heroes: [],
  maps: [],
  presetTags: [],
  seasons: [],
  videos: [],
  galleryReqSeq: 0,
  filteredOutCount: 0,
  activeTagFilter: '',
  batchMode: false,
  selectedIds: new Set(),
  currentVideo: null,
  exportVideo: null,
  cutReqSeq: 0,
  exportQueue: [],
  exportMode: 'target_size',
  exportDest: 'clipboard',
  manualTrimMode: false,
  outroKeepSec: 4.5,
  outroFullSec: 7.4,
  exportJobId: null,
  exportActive: false,
  exportCancelRequested: false,
  clipboardJobIds: [],
  lastExportedPath: '',
  quickExportJobId: null,
  quickExportActive: false,
  quickExportAutoHideTimer: null,
  quickExportLastOutputPath: '',
  controlMemos: [],
  detectedBattleNetAccounts: [],
  activeMemoId: '',
  appVersion: '',
  appEdition: '',
  checkingUpdate: false
};

const $ = (id) => document.getElementById(id);

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
  return data;
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function effectiveHero(v) {
  return v.metadata?.hero || v.detectedHero || '';
}

function effectiveMap(v) {
  return v.metadata?.map || v.detectedMap || '';
}

function effectiveTitle(v) {
  return v.metadata?.alias || v.fileName;
}

async function loadAll() {
  const reqId = ++state.galleryReqSeq;
  try {
    const statusData = await api('/api/status?includeVideos=true');
    if (reqId !== state.galleryReqSeq) return;
    if (state.status?.activeVideoPath !== statusData.status.activeVideoPath) state.selectedIds.clear();
    state.status = statusData.status;
    state.settings = statusData.settings;
    state.appVersion = (statusData.appVersion || statusData.status?.appVersion || '').trim();
    state.appEdition = (statusData.appEdition || statusData.status?.appEdition || '').trim();
    state.heroes = statusData.heroes || [];
    state.maps = statusData.maps || [];
    state.presetTags = statusData.presetTags || [];
    state.seasons = statusData.seasons || [];
    state.videos = statusData.videos || [];
    if (state.selectedIds.size) {
      const available = new Set(state.videos.map(v => v.id));
      for (const id of state.selectedIds) {
        if (!available.has(id)) state.selectedIds.delete(id);
      }
    }
    state.filteredOutCount = statusData.filteredOutCount || 0;

    renderTopbar();
    populateSelectors();
    renderHeroStatsBar();
    renderTagFilterBar();
    renderGallery();
  } catch (err) {
    if (reqId === state.galleryReqSeq) showToast(`加载失败：${err.message}`);
  }
}

function syncTopbarHeight() {
  const bar = document.querySelector('.topbar');
  if (bar) document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`);
}

function renderTopbar() {
  const s = state.status;
  $('dirInfo').textContent = `当前目录：${s.activeVideoPath}`;
  $('dirInfo').title = `${s.activeVideoPath}（点击在资源管理器中打开）`;
  $('btnRestoreGameDir').classList.toggle('hidden', !state.settings?.customVideoDir);

  const gp = $('gameStatusPill');
  gp.className = 'pill ' + (s.isGameRunning ? 'warn' : 'ok');
  gp.textContent = s.isGameRunning ? '守望先锋运行中（迁移前请关闭）' : '游戏未运行';

  const fp = $('ffmpegPill');
  if (s.ffmpegAvailable) {
    const srcLabel = s.ffmpegSource === 'bundled' ? '内置' : (s.ffmpegSource === 'custom' ? '自定义' : '系统PATH');
    fp.className = 'pill ok';
    fp.textContent = `FFmpeg 就绪 (${srcLabel})`;
    fp.title = s.ffmpegPath;
  } else {
    fp.className = 'pill err';
    fp.textContent = '未检测到 FFmpeg（仅支持无损改名导出）';
  }

  const verPill = $('appVersionPill');
  const setVer = $('setAppVersion');
  const ver = (state.appVersion || s.appVersion || '').replace(/^v/i, '');
  const edition = state.appEdition || s.appEdition || '';
  if (verPill) {
    verPill.textContent = ver ? (edition ? `v${ver} · ${edition}` : `v${ver}`) : 'v--';
    verPill.title = ver
      ? `当前版本 v${ver}${edition ? `（${edition} 版）` : ''}，点击检查更新`
      : '点击检查更新';
  }
  if (setVer) {
    setVer.textContent = ver ? (edition ? `v${ver}（${edition} 版）` : `v${ver}`) : '未知版本';
  }
  syncTopbarHeight();
}

function populateSelectors() {
  const fillSelect = (sel, items, emptyLabel) => {
    const prev = sel.value;
    sel.innerHTML = `<option value="">${emptyLabel}</option>` +
      items.map(x => `<option value="${escapeHtml(x)}">${escapeHtml(x)}</option>`).join('');
    if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  };
  fillSelect($('heroFilter'), state.heroes, '全部英雄');
  fillSelect($('mapFilter'), state.maps, '全部地图');
  fillSelect($('metaHero'), state.heroes, '未指定 / 自动');
  fillSelect($('metaMap'), state.maps, '未指定地图');

  const seasonSel = $('seasonFilter');
  const prevSeason = seasonSel.value;
  const seasonCounts = new Map();
  state.videos.forEach(v => {
    if (v.seasonId) seasonCounts.set(v.seasonId, (seasonCounts.get(v.seasonId) || 0) + 1);
  });
  seasonSel.innerHTML = `<option value="">全部国服赛季</option>` +
    state.seasons.map(s => {
      const cnt = seasonCounts.get(s.id) || 0;
      return `<option value="${escapeHtml(s.id)}">${escapeHtml(s.label)} (${cnt})</option>`;
    }).join('');
  if ([...seasonSel.options].some(o => o.value === prevSeason)) seasonSel.value = prevSeason;
  populateStatsSeasons();
}

function renderTagFilterBar() {
  const allTags = new Set(state.presetTags);
  state.videos.forEach(v => (v.metadata?.tags || []).forEach(t => allTags.add(t)));
  const bar = $('tagFilterBar');
  bar.innerHTML = `<span style="font-size:12px;color:var(--muted)">标签筛选：</span>`;

  const mkChip = (label, value) => {
    const btn = document.createElement('button');
    btn.className = 'chip' + (state.activeTagFilter === value ? ' active' : '');
    btn.textContent = label;
    btn.onclick = () => {
      state.activeTagFilter = state.activeTagFilter === value ? '' : value;
      renderTagFilterBar();
      renderGallery();
    };
    return btn;
  };

  bar.appendChild(mkChip('全部', ''));
  allTags.forEach(t => bar.appendChild(mkChip(t, t)));
}

function renderHeroStatsBar() {
  const bar = $('heroStatsBar');
  const counts = new Map();
  state.videos.forEach(v => {
    const h = effectiveHero(v);
    if (h) counts.set(h, (counts.get(h) || 0) + 1);
  });
  if (counts.size === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `<span style="font-size:12px;color:var(--muted)">常用英雄：</span>`;
  const activeHero = $('heroFilter').value;

  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  sorted.forEach(([hero, cnt]) => {
    const btn = document.createElement('button');
    btn.className = 'chip' + (activeHero === hero ? ' active' : '');
    btn.textContent = `${hero} (${cnt})`;
    btn.onclick = () => {
      $('heroFilter').value = activeHero === hero ? '' : hero;
      renderHeroStatsBar();
      renderGallery();
    };
    bar.appendChild(btn);
  });
}

function selectedVisibleVideos(list = getFilteredVideos()) {
  return list.filter(video => state.selectedIds.has(video.id));
}

async function tagSelectedVideos(ids, tag) {
  const result = await api('/api/videos/batch-tag', { method: 'POST', body: JSON.stringify({ ids, tag }) });
  const missing = result.missing ? `，${result.missing} 个文件已不可用` : '';
  showToast(`已为 ${result.updated} 个视频新增标签「${tag}」${missing}`);
  await loadAll();
}

async function deleteSelectedVideos() {
  const ids = selectedVisibleVideos().map(v => v.id);
  if (!ids.length || !confirm(`确定将选中的 ${ids.length} 个视频移入回收站吗？`)) return;
  try {
    const result = await api('/api/videos/batch-delete', { method: 'POST', body: JSON.stringify({ ids }) });
    const failed = result.failed ? `，${result.failed} 个未移入` : '';
    showToast(`已将 ${result.deleted} 个视频移入回收站${failed}`);
  } catch (err) {
    showToast(err.message);
  } finally {
    // 刷新时仅移除已经不存在的选中项，方便重试失败的文件。
    await loadAll();
  }
}

function batchCountText(list) {
  const visible = selectedVisibleVideos(list).length;
  const hidden = state.selectedIds.size - visible;
  return hidden ? `已选 ${visible} 个可见视频（另有 ${hidden} 个隐藏，不参与操作）` : `已选 ${visible} 个`;
}

function renderBatchBar(list) {
  $('btnToggleBatch').classList.toggle('btn-accent', state.batchMode);
  $('batchBar').classList.toggle('hidden', !state.batchMode);
  if (state.batchMode) $('batchCountText').textContent = batchCountText(list);
}

function videoTimestampMs(v) {
  const raw = v.capturedAt || v.lastModified;
  const ms = raw ? new Date(raw).getTime() : 0;
  return Number.isFinite(ms) ? ms : 0;
}

function getFilteredVideos() {
  const q = $('searchInput').value.trim().toLowerCase();
  const hero = $('heroFilter').value;
  const map = $('mapFilter').value;
  const season = $('seasonFilter').value;
  const timeRange = $('timeRangeFilter').value;
  const dateFromStr = $('dateFrom').value;
  const dateToStr = $('dateTo').value;
  const favOnly = $('favOnly').checked;
  const sort = $('sortSelect').value;

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yearStart = new Date(now.getFullYear(), 0, 1).getTime();
  const fromMs = dateFromStr ? new Date(dateFromStr + 'T00:00:00').getTime() : null;
  const toMs = dateToStr ? new Date(dateToStr + 'T23:59:59.999').getTime() : null;

  const list = state.videos.filter(v => {
    if (favOnly && !v.metadata?.favorite) return false;
    if (hero && effectiveHero(v) !== hero) return false;
    if (map && effectiveMap(v) !== map) return false;
    if (season && v.seasonId !== season) return false;
    if (timeRange) {
      const ts = videoTimestampMs(v);
      if (timeRange === 'today' && ts < todayStart) return false;
      if (timeRange === '7d' && ts < Date.now() - 7 * 86400000) return false;
      if (timeRange === '30d' && ts < Date.now() - 30 * 86400000) return false;
      if (timeRange === '90d' && ts < Date.now() - 90 * 86400000) return false;
      if (timeRange === 'year' && ts < yearStart) return false;
      if (timeRange === 'custom') {
        if (fromMs !== null && ts < fromMs) return false;
        if (toMs !== null && ts > toMs) return false;
      }
    }
    if (state.activeTagFilter && !(v.metadata?.tags || []).includes(state.activeTagFilter)) return false;
    if (q) {
      const hay = [
        v.fileName,
        v.metadata?.alias || '',
        v.metadata?.notes || '',
        effectiveHero(v),
        effectiveMap(v),
        v.seasonLabel || '',
        v.detectedHighlightType || '',
        ...(v.metadata?.tags || [])
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list.sort((a, b) => {
    if (sort === 'oldest') return videoTimestampMs(a) - videoTimestampMs(b);
    if (sort === 'largest') return b.sizeBytes - a.sizeBytes;
    if (sort === 'hero') return effectiveHero(a).localeCompare(effectiveHero(b), 'zh-CN');
    return videoTimestampMs(b) - videoTimestampMs(a);
  });
  return list;
}

// 文件被替换或切换目录后，浏览器需要重新加载同名视频和缩略图。
function mediaQuery(video) {
  return `name=${encodeURIComponent(video.id)}&v=${encodeURIComponent(video.mediaVersion)}`;
}

function renderGallery() {
  const list = getFilteredVideos();
  renderBatchBar(list);
  const totalBytes = list.reduce((acc, v) => acc + v.sizeBytes, 0);
  const filteredNote = state.filteredOutCount > 0 ? ` · 已忽略 ${state.filteredOutCount} 个非守望视频` : '';
  $('statsText').textContent = `显示 ${list.length} / ${state.videos.length} 个视频 · 共 ${formatBytes(totalBytes)}${filteredNote}`;

  const grid = $('videoGrid');
  const empty = $('emptyState');
  if (state.videos.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    $('emptyPathHint').textContent = `当前扫描路径：${state.status?.activeVideoPath || ''}${filteredNote}`;
    return;
  }
  empty.classList.add('hidden');
  grid.innerHTML = '';

  const useFfmpegThumb = state.status?.ffmpegAvailable;
  list.forEach(v => {
    const card = document.createElement('div');
    const isSel = state.batchMode && state.selectedIds.has(v.id);
    card.className = 'card video-card' + (isSel ? ' selected' : '');
    card.dataset.id = v.id;

    const hero = effectiveHero(v) || '未识别英雄';
    const query = mediaQuery(v);
    const thumbHtml = useFfmpegThumb
      ? `<img src="/media/thumb?${query}" loading="lazy" alt="" onerror="this.outerHTML='<div class=thumb-placeholder>点击播放</div>'" />`
      : `<video src="/media/video?${query}#t=3.8" preload="metadata" muted playsinline></video>`;

    const mapName = effectiveMap(v);
    const mapTag = mapName ? `<span class="tag-pill map">${escapeHtml(mapName)}</span>` : '';
    const typeTag = v.detectedHighlightType ? `<span class="tag-pill type">${escapeHtml(v.detectedHighlightType)}</span>` : '';
    const seasonShort = (v.seasonLabel || '').replace('国服回归 ', '').replace('国服 ', '').split('·')[0].trim();
    const seasonTag = seasonShort ? `<span class="tag-pill season" title="${escapeHtml(v.seasonLabel)}">${escapeHtml(seasonShort)}</span>` : '';
    const tagsHtml = (v.metadata?.tags || []).map(t => `<span class="tag-pill">${escapeHtml(t)}</span>`).join('');
    const selectBadge = state.batchMode ? `<div class="select-check">${isSel ? '✓' : ''}</div>` : '';

    card.innerHTML = `
      <div class="thumb-wrap" data-action="play">
        ${thumbHtml}
        <span class="hero-badge">${escapeHtml(hero)}</span>
        <button class="fav-star ${v.metadata?.favorite ? 'active' : ''}" data-action="fav" title="收藏">★</button>
        ${selectBadge}
        <span class="size-badge">${formatBytes(v.sizeBytes)}</span>
      </div>
      <div class="card-body">
        <div class="card-title" title="${escapeHtml(v.fileName)}">${escapeHtml(effectiveTitle(v))}</div>
        <div class="card-sub">
          <span>${escapeHtml(v.detectedDate)}</span>
          <span>${escapeHtml(v.fileName)}</span>
        </div>
        <div class="card-tags">${typeTag}${mapTag}${seasonTag}${tagsHtml}</div>
        <div class="card-actions">
          <button class="btn btn-sm btn-accent" data-action="play">播放 / 标注</button>
          <button class="btn btn-sm" data-action="export">压制 / 导出</button>
          <button class="btn btn-sm" data-action="reveal">定位</button>
        </div>
      </div>
    `;

    const thumbWrap = card.querySelector('.thumb-wrap');
    card.querySelectorAll('[data-action="play"]').forEach(el => {
      el.onclick = () => {
        if (state.batchMode) {
          toggleCardSelect(card, list);
        } else {
          openPlayerModal(v);
        }
      };
    });

    if (useFfmpegThumb) {
      let hoverTimer = null;
      let previewVideo = null;
      thumbWrap.addEventListener('mouseenter', () => {
        if (state.batchMode) return;
        hoverTimer = setTimeout(() => {
          previewVideo = document.createElement('video');
          previewVideo.src = `/media/video?${query}#t=4`;
          previewVideo.muted = true;
          previewVideo.autoplay = true;
          previewVideo.loop = true;
          previewVideo.playsInline = true;
          previewVideo.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1;';
          thumbWrap.appendChild(previewVideo);
        }, 550);
      });
      thumbWrap.addEventListener('mouseleave', () => {
        clearTimeout(hoverTimer);
        if (previewVideo) {
          previewVideo.pause();
          previewVideo.removeAttribute('src');
          previewVideo.load();
          previewVideo.remove();
          previewVideo = null;
        }
      });
    }

    card.querySelector('[data-action="fav"]').onclick = (e) => {
      e.stopPropagation();
      toggleFavorite(v);
    };
    card.querySelector('[data-action="export"]').onclick = () => openExportModal(v);
    card.querySelector('[data-action="reveal"]').onclick = () => revealFile(v.id);
    grid.appendChild(card);
  });
}

function setCardSelected(card, selected) {
  const id = card.dataset.id;
  if (selected) state.selectedIds.add(id);
  else state.selectedIds.delete(id);
  card.classList.toggle('selected', selected);
  card.querySelector('.select-check').textContent = selected ? '✓' : '';
}

function toggleCardSelect(card, list) {
  // 仅更新选中标记，保留已加载的图片和视频节点。
  setCardSelected(card, !state.selectedIds.has(card.dataset.id));
  renderBatchBar(list);
}

async function toggleFavorite(v) {
  const meta = { ...(v.metadata || {}), favorite: !v.metadata?.favorite };
  await api('/api/videos/metadata', {
    method: 'POST',
    body: JSON.stringify({ id: v.id, metadata: meta })
  });
  v.metadata = meta;
  renderGallery();
}

async function revealFile(videoId) {
  try {
    await api('/api/files/reveal', { method: 'POST', body: JSON.stringify({ videoId }) });
  } catch (err) {
    showToast(err.message);
  }
}

function hidePotgContextMenu() {
  const menu = $('potgContextMenu');
  if (!menu) return;
  menu.classList.add('hidden');
  menu.innerHTML = '';
}

const QUICK_EXPORT_PRESETS = {
  'quick-24m': {
    title: '正在快速压缩导出…',
    mode: 'target_size',
    customResolution: '1080',
    customFps: '60',
    targetSizeMb: 24,
    outputToClipboard: true
  },
  'quick-10m': {
    title: '正在压成 10MB 内…',
    mode: 'target_size',
    customResolution: '1080',
    customFps: '60',
    targetSizeMb: 9.5,
    outputToClipboard: true
  },
  'quick-gif': {
    title: '正在快速转轻量 GIF…',
    mode: 'gif',
    gifQuality: 'balanced',
    outputToClipboard: true
  },
  'quick-vertical': {
    title: '正在快速转 9:16 竖屏…',
    mode: 'target_size',
    customResolution: '1080',
    customFps: '60',
    targetSizeMb: 24,
    vertical9x16: true,
    verticalStyle: 'blur_bg',
    outputToClipboard: true
  }
};

function hideQuickExportToast() {
  clearTimeout(state.quickExportAutoHideTimer);
  state.quickExportAutoHideTimer = null;
  const el = $('quickExportToast');
  if (el) el.classList.add('hidden');
  document.body.classList.remove('has-quick-export-toast');
}

function showQuickExportToast() {
  clearTimeout(state.quickExportAutoHideTimer);
  state.quickExportAutoHideTimer = null;
  const el = $('quickExportToast');
  if (el) el.classList.remove('hidden');
  document.body.classList.add('has-quick-export-toast');
}

function handleQuickExportTerminal(status) {
  state.quickExportActive = false;
  state.quickExportJobId = null;

  const toast = $('quickExportToast');
  const cancelBtn = $('btnQuickExpCancel');
  const recopyBtn = $('btnQuickExpRecopy');
  const closeBtn = $('btnQuickExpClose');
  cancelBtn.classList.add('hidden');
  cancelBtn.disabled = false;
  closeBtn.classList.remove('hidden');

  if (status.state === 'completed') {
    toast.classList.remove('is-err');
    toast.classList.add('is-done');
    $('quickExpFill').style.width = '100%';
    $('quickExpPct').textContent = '100%';
    $('quickExpTitle').textContent = '✅ 导出完成';
    $('quickExpMsg').textContent = status.copiedToClipboard
      ? '已复制到剪贴板，直接 Ctrl+V 发送（关闭软件自动清理）'
      : (status.message || '导出完成');
    state.quickExportLastOutputPath = status.outputPath || '';
    recopyBtn.classList.toggle('hidden', !state.quickExportLastOutputPath);
    showToast(status.copiedToClipboard ? '导出完成，已复制到剪贴板' : '快速导出完成');
    clearTimeout(state.quickExportAutoHideTimer);
    state.quickExportAutoHideTimer = setTimeout(hideQuickExportToast, 6000);
  } else {
    toast.classList.remove('is-done');
    toast.classList.add('is-err');
    recopyBtn.classList.add('hidden');
    const isCancelled = status.state === 'cancelled';
    $('quickExpTitle').textContent = isCancelled ? '已取消快速导出' : '导出失败';
    const msg = status.message || (isCancelled ? '任务已取消' : '导出失败');
    $('quickExpMsg').textContent = msg;
    showToast(msg);
  }
}

// 串行查询进度，避免慢响应重复触发下一项导出。
async function waitForExport(job, onProgress) {
  let failures = 0;
  while (job.state === 'running') {
    await new Promise(resolve => setTimeout(resolve, failures ? 1200 : 450));
    try {
      job = await api(`/api/export/status?jobId=${encodeURIComponent(job.jobId)}`, {
        signal: AbortSignal.timeout(5000)
      });
      failures = 0;
    } catch (err) {
      failures++;
      if (failures >= 3) throw new Error(`无法确认导出状态，任务可能仍在运行：${err.message}`);
      onProgress(job.progressPercent, `进度查询失败，正在重试（${failures}/2）`);
      continue;
    }
    onProgress(job.progressPercent, job.message);
  }
  return job;
}

async function startQuickClipboardExport(video, preset) {
  if (!video || !preset) return;
  if (!state.status?.ffmpegAvailable) {
    showToast('未检测到 FFmpeg，无法执行后台快速压制导出（请先配置 FFmpeg 或使用完整版）');
    return;
  }
  if (state.quickExportActive) {
    showToast('已有后台快速导出任务正在进行，请稍候或先取消');
    return;
  }

  const tpl = state.settings?.namingTemplate || '{hero}_{date}_{alias}';
  const outName = buildTemplateName(video, tpl);
  const defaultTrimIntro = state.settings?.defaultTrimIntro ?? false;
  const defaultIntroSec = state.settings?.defaultIntroSec ?? 5.2;
  const defaultTrimOutro = state.settings?.defaultTrimOutro ?? true;
  const defaultOutroMode = state.settings?.defaultOutroMode || 'keep_logo';
  const outroKeepSec = state.settings?.defaultOutroKeepLogoSec ?? 4.5;
  const outroFullSec = state.settings?.defaultOutroFullSec ?? 7.4;
  const defaultOutroSec = defaultOutroMode === 'full' ? outroFullSec : outroKeepSec;
  const trimStartSec = defaultTrimIntro && Number(defaultIntroSec) > 0 ? Number(defaultIntroSec) : null;
  const trimOutroSec = defaultTrimOutro && Number(defaultOutroSec) > 0 ? Number(defaultOutroSec) : null;

  const toast = $('quickExportToast');
  toast.classList.remove('is-done', 'is-err');
  $('quickExpTitle').textContent = preset.title || '正在快速压缩导出…';
  $('quickExpPct').textContent = '0%';
  $('quickExpFill').style.width = '0%';
  $('quickExpMsg').textContent = `准备处理：${video.fileName}`;
  $('btnQuickExpCancel').classList.remove('hidden');
  state.quickExportActive = true;
  $('btnQuickExpCancel').disabled = true;
  $('btnQuickExpRecopy').classList.add('hidden');
  $('btnQuickExpClose').classList.add('hidden');
  showQuickExportToast();

  try {
    const payload = {
      videoId: video.id,
      mode: preset.mode,
      outputToClipboard: true,
      outputDir: state.settings?.defaultExportDir || '',
      outputName: outName,
      overwrite: false,
      customResolution: preset.customResolution || '1080',
      customFps: preset.customFps || '60',
      customCrf: preset.customCrf || 23,
      targetSizeMb: preset.mode === 'target_size' ? (preset.targetSizeMb || 24) : null,
      vertical9x16: !!preset.vertical9x16,
      verticalStyle: preset.verticalStyle || 'blur_bg',
      blurTopAuthor: false,
      blurBottomBattleTag: false,
      gifQuality: preset.gifQuality || 'balanced',
      trimStartSec,
      trimEndSec: null,
      trimOutroSec
    };
    const job = await api('/api/export', { method: 'POST', body: JSON.stringify(payload) });
    state.quickExportJobId = job.jobId;
    $('btnQuickExpCancel').disabled = false;
    const result = await waitForExport(job, (pct, message) => {
      $('quickExpFill').style.width = `${pct}%`;
      $('quickExpPct').textContent = `${pct}%`;
      $('quickExpMsg').textContent = message;
    });
    handleQuickExportTerminal(result);
  } catch (err) {
    handleQuickExportTerminal({ state: 'failed', message: err.message || '启动快速导出失败' });
  }
}

function openPotgContextMenu(video, clientX, clientY) {
  const menu = $('potgContextMenu');
  if (!menu || !video) return;

  const isMultiSelected = state.selectedIds.size > 0 && state.selectedIds.has(video.id);
  const isFav = !!video.metadata?.favorite;
  const parts = [];

  if (isMultiSelected) {
    parts.push(`<div class="context-menu-header">${escapeHtml(batchCountText())}</div>`);
    parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="batch-tag">${escapeHtml('🏷 批量打标签')}</button>`);
    parts.push(`<button type="button" class="context-menu-item danger" role="menuitem" data-ctx="batch-delete">${escapeHtml('🗑 批量移入回收站')}</button>`);
    parts.push(`<div class="context-menu-sep" role="separator"></div>`);
  }

  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="quick-24m">${escapeHtml('⚡ 快速压缩导出并复制到剪贴板')}</button>`);
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="quick-10m">${escapeHtml('🎯 压成 10MB 内并复制到剪贴板')}</button>`);
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="quick-gif">${escapeHtml('🎞 快速转轻量 GIF 并复制到剪贴板')}</button>`);
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="quick-vertical">${escapeHtml('📱 快速转 9:16 竖屏并复制到剪贴板')}</button>`);
  parts.push(`<div class="context-menu-sep" role="separator"></div>`);
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="copy-orig">${escapeHtml('📋 复制原视频到剪贴板')}</button>`);
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="toggle-fav">${escapeHtml(isFav ? '☆ 取消收藏' : '★ 设为收藏亮点')}</button>`);
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="reveal">${escapeHtml('📂 在资源管理器中定位')}</button>`);
  parts.push(`<div class="context-menu-sep" role="separator"></div>`);
  parts.push(`<button type="button" class="context-menu-item danger" role="menuitem" data-ctx="delete">${escapeHtml('🗑 移入回收站')}</button>`);

  menu.innerHTML = parts.join('');
  menu.classList.remove('hidden');
  menu.style.left = '0px';
  menu.style.top = '0px';

  const pad = 8;
  const maxX = Math.max(pad, window.innerWidth - menu.offsetWidth - pad);
  const maxY = Math.max(pad, window.innerHeight - menu.offsetHeight - pad);
  const clampedX = Math.min(Math.max(pad, clientX), maxX);
  const clampedY = Math.min(Math.max(pad, clientY), maxY);
  menu.style.left = `${clampedX}px`;
  menu.style.top = `${clampedY}px`;

  menu.querySelectorAll('[data-ctx]').forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const action = btn.dataset.ctx;
      hidePotgContextMenu();
      try {
        if (QUICK_EXPORT_PRESETS[action]) {
          await startQuickClipboardExport(video, QUICK_EXPORT_PRESETS[action]);
        } else if (action === 'copy-orig') {
          const filePath = video.fullPath || video.path || '';
          if (!filePath) throw new Error('未找到原视频文件路径');
          await api('/api/files/copy-clipboard', { method: 'POST', body: JSON.stringify({ path: filePath }) });
          showToast('已复制原视频到剪贴板，可直接 Ctrl+V 发微信/QQ！');
        } else if (action === 'reveal') {
          await revealFile(video.id);
        } else if (action === 'toggle-fav') {
          await toggleFavorite(video);
          showToast(video.metadata?.favorite ? '已设为收藏亮点' : '已取消收藏');
        } else if (action === 'delete') {
          if (!confirm(`确定将 "${video.fileName}" 移入回收站吗？`)) return;
          await api(`/api/videos?name=${encodeURIComponent(video.id)}`, { method: 'DELETE' });
          state.selectedIds.delete(video.id);

          showToast('已移入回收站');
          await loadAll();
        } else if (action === 'batch-tag') {
          const ids = selectedVisibleVideos().map(v => v.id);
          if (!ids.length) return;
          const tag = prompt(`请输入要为选中的 ${ids.length} 个视频添加的标签：`, '');
          const cleanTag = (tag || '').trim();
          if (!cleanTag) return;
          await tagSelectedVideos(ids, cleanTag);
        } else if (action === 'batch-delete') {
          await deleteSelectedVideos();
        }
      } catch (err) {
        showToast(err.message || '操作失败');
      }
    };
  });
}

function openPlayerModal(v) {
  state.currentVideo = v;
  $('playerTitle').textContent = effectiveTitle(v);
  $('playerOrigName').textContent = `原文件：${v.fileName}`;

  const player = $('videoPlayer');
  player.src = `/media/video?${mediaQuery(v)}`;
  player.playbackRate = 1;
  document.querySelectorAll('.speed-btn').forEach(b => b.classList.toggle('active', b.dataset.rate === '1'));

  $('metaAlias').value = v.metadata?.alias || '';
  $('metaHero').value = v.metadata?.hero || v.detectedHero || '';
  $('metaMap').value = effectiveMap(v);
  $('metaNotes').value = v.metadata?.notes || '';
  $('metaFav').checked = !!v.metadata?.favorite;

  const existingTags = v.metadata?.tags || [];
  const customTags = existingTags.filter(t => !state.presetTags.includes(t));
  $('metaCustomTags').value = customTags.join(', ');

  const presetBox = $('metaPresetTags');
  presetBox.innerHTML = '';
  state.presetTags.forEach(t => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip' + (existingTags.includes(t) ? ' active' : '');
    btn.textContent = t;
    btn.onclick = () => btn.classList.toggle('active');
    presetBox.appendChild(btn);
  });

  $('playerModal').classList.remove('hidden');
}

async function saveCurrentMetadata() {
  const v = state.currentVideo;
  if (!v) return;

  const selectedPresets = [...$('metaPresetTags').querySelectorAll('.chip.active')].map(b => b.textContent);
  const custom = $('metaCustomTags').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const tags = [...new Set([...selectedPresets, ...custom])];

  const meta = {
    alias: $('metaAlias').value.trim(),
    hero: $('metaHero').value,
    map: $('metaMap').value,
    tags,
    favorite: $('metaFav').checked,
    notes: $('metaNotes').value.trim()
  };

  await api('/api/videos/metadata', {
    method: 'POST',
    body: JSON.stringify({ id: v.id, metadata: meta })
  });
  v.metadata = meta;
  renderTagFilterBar();
  renderGallery();
  showToast('标注已保存');
}

function buildTemplateName(v, tpl) {
  const hero = effectiveHero(v) || '未分类英雄';
  const map = effectiveMap(v) || '未知地图';
  const date = v.detectedDate || '';
  const alias = v.metadata?.alias || '全场最佳';
  const tags = (v.metadata?.tags || []).join('_') || '高光';
  const orig = v.fileName.replace(/\.(mp4|webm)$/i, '');

  return tpl
    .replaceAll('{hero}', hero)
    .replaceAll('{map}', map)
    .replaceAll('{date}', date)
    .replaceAll('{alias}', alias)
    .replaceAll('{tags}', tags)
    .replaceAll('{orig}', orig)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_|_$/g, '');
}

function updateExportPreview() {
  if (state.exportQueue.length > 1) {
    $('expPreviewName').textContent = `批量模式：共 ${state.exportQueue.length} 个视频，将按模板各自命名`;
    return;
  }
  let name = $('expFileName').value.trim() || 'OW_Highlight';
  name = name.replace(/[\\/:*?"<>|]/g, '_').replace(/\.(mp4|webm|gif)$/i, '');
  let ext = '.mp4';
  if (state.exportMode === 'gif') ext = '.gif';
  if (state.exportMode === 'copy' && /\.webm$/i.test(state.exportVideo?.fileName)) ext = '.webm';
  $('expPreviewName').textContent = name + ext;
}

function syncTrimModeUi() {
  const manual = state.manualTrimMode;
  $('quickTrimBox').classList.toggle('hidden', manual);
  $('manualTrimInputs').classList.toggle('hidden', !manual);
  $('btnToggleManualTrim').classList.toggle('active', manual);
  $('expIntroSec').disabled = !$('expTrimIntro').checked;
  const outroOn = $('expTrimOutro').checked;
  $('expOutroMode').disabled = !outroOn;
  $('expOutroSec').disabled = !outroOn;
}

function selectExportDest(dest) {
  const target = dest === 'folder' ? 'folder' : 'clipboard';
  state.exportDest = target;
  document.querySelectorAll('#expDestToggle .exp-dest-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.dest === target);
  });
  $('expOutputDirRow').classList.toggle('hidden', target !== 'folder');
  $('expClipboardHint').classList.toggle('hidden', target !== 'clipboard');
  $('btnStartExport').textContent = target === 'clipboard' ? '导出并复制到剪贴板' : '开始导出';
}

function openExportModal(v, initialTrimStart = null, queueList = null) {
  if (state.exportActive) {
    $('exportModal').classList.remove('hidden');
    showToast('已有导出任务正在进行');
    return;
  }
  state.cutReqSeq++;
  $('btnAutoCut').disabled = false;
  $('btnAutoCut').textContent = '自动识别切点';
  state.exportQueue = queueList && queueList.length > 0 ? queueList : [v];
  state.exportVideo = state.exportQueue[0];
  state.lastExportedPath = '';
  state.clipboardJobIds = [];

  $('expOutputDir').value = state.settings?.defaultExportDir || '';
  const tpl = state.settings?.namingTemplate || '{hero}_{date}_{alias}';
  $('expFileName').disabled = state.exportQueue.length > 1;
  $('expFileName').value = state.exportQueue.length > 1 ? tpl : buildTemplateName(state.exportVideo, tpl);

  // Default preset: 1080p 60fps target_size 24MB, clipboard-first
  $('expCustomRes').value = '1080';
  $('expCustomFps').value = '60';
  $('expTargetSizeMb').value = '24';
  selectExportDest('clipboard');

  const ffOk = !!state.status?.ffmpegAvailable;
  state.outroKeepSec = state.settings?.defaultOutroKeepLogoSec ?? 4.5;
  state.outroFullSec = state.settings?.defaultOutroFullSec ?? 7.4;

  if (initialTrimStart != null) {
    state.manualTrimMode = true;
    $('expTrimIntro').checked = false;
    $('expTrimOutro').checked = false;
    $('expTrimStart').value = initialTrimStart > 0.2 ? initialTrimStart.toFixed(1) : '';
    $('expTrimEnd').value = '';
  } else {
    state.manualTrimMode = false;
    $('expTrimIntro').checked = ffOk && (state.settings?.defaultTrimIntro ?? false);
    $('expTrimOutro').checked = ffOk && (state.settings?.defaultTrimOutro ?? true);
    $('expIntroSec').value = state.settings?.defaultIntroSec ?? 5.2;
    const mode = state.settings?.defaultOutroMode || 'keep_logo';
    $('expOutroMode').value = mode;
    $('expOutroSec').value = mode === 'full' ? state.outroFullSec : state.outroKeepSec;
    $('expTrimStart').value = '';
    $('expTrimEnd').value = '';
  }
  syncTrimModeUi();

  $('exportProgressBox').classList.add('hidden');
  $('exportDoneActions').classList.add('hidden');
  $('btnCancelExport').classList.add('hidden');
  $('btnStartExport').disabled = false;

  if (!state.status?.ffmpegAvailable) {
    selectExportMode('copy');
  } else {
    selectExportMode('target_size');
  }
  updateExportPreview();
  $('exportModal').classList.remove('hidden');
}

function selectExportMode(mode) {
  state.exportMode = mode;
  document.querySelectorAll('#exportModeGrid .mode-card').forEach(c => {
    c.classList.toggle('active', c.dataset.mode === mode);
  });
  const isTarget = mode === 'target_size';
  $('customEncodeBox').classList.toggle('hidden', mode !== 'custom' && !isTarget);
  $('expCrfCol').classList.toggle('hidden', isTarget);
  $('targetSizeBox').classList.toggle('hidden', !isTarget);
  $('gifOptionsBox').classList.toggle('hidden', mode !== 'gif');
  $('visualEnhanceBox').classList.toggle('hidden', mode === 'copy' || mode === 'gif');
  if (isTarget) updateTargetBitrateHint();
  updateExportPreview();
}

function updateTargetBitrateHint() {
  const mb = Math.max(1, Number($('expTargetSizeMb').value) || 24);
  const res = $('expCustomRes').value;
  const fps = $('expCustomFps').value;
  const audioKbps = mb <= 12 ? 96 : 128;
  const estDur = 15.0; // Typical trimmed POTG duration for instant UI preview
  const videoKbps = Math.max(250, Math.floor(mb * 8192 * 0.92 / estDur) - audioKbps);
  let warn = '';
  if ((res === '1080' || res === 'orig') && (fps === '60' || fps === 'orig') && videoKbps < 1800) {
    warn = ' · 当前分辨率/帧率下码率偏低，建议降至 720p 或 30fps 以保清晰度';
  }
  $('targetBitrateHint').textContent = `按 ~15 秒片段估算：视频码率约 ${videoKbps} kbps + 音频 ${audioKbps} kbps（尊重当前自选分辨率与帧率）${warn}`;
}

function buildExportRequest(v) {
  const total = state.exportQueue.length;
  const tpl = state.settings?.namingTemplate || '{hero}_{date}_{alias}';
  const outName = total > 1 ? buildTemplateName(v, tpl) : $('expFileName').value.trim();
  let trimStart = null;
  let trimEnd = null;
  let trimOutro = null;
  if (state.manualTrimMode) {
    trimStart = $('expTrimStart').value ? Number($('expTrimStart').value) : null;
    trimEnd = $('expTrimEnd').value ? Number($('expTrimEnd').value) : null;
  } else {
    if ($('expTrimIntro').checked && $('expIntroSec').value)
      trimStart = Number($('expIntroSec').value);
    if ($('expTrimOutro').checked && $('expOutroSec').value)
      trimOutro = Number($('expOutroSec').value);
  }

  return {
    videoId: v.id,
    mode: state.exportMode,
    outputToClipboard: state.exportDest === 'clipboard',
    deferClipboard: total > 1 && state.exportDest === 'clipboard',
    outputDir: $('expOutputDir').value.trim(),
    outputName: outName,
    overwrite: false,
    customResolution: $('expCustomRes').value,
    customFps: $('expCustomFps').value,
    customCrf: Number($('expCustomCrf').value) || 23,
    targetSizeMb: state.exportMode === 'target_size' ? (Number($('expTargetSizeMb').value) || 24) : null,
    vertical9x16: $('expVertical9x16').checked,
    verticalStyle: $('expVerticalStyle').value || 'blur_bg',
    blurTopAuthor: $('expBlurTopAuthor').checked,
    blurBottomBattleTag: $('expBlurBottomTag').checked,
    gifQuality: $('expGifQuality').value,
    trimStartSec: trimStart,
    trimEndSec: trimEnd,
    trimOutroSec: trimOutro
  };
}

async function copyBatchToClipboard() {
  const result = await api('/api/export/copy-clipboard', {
    method: 'POST',
    body: JSON.stringify({ jobIds: state.clipboardJobIds })
  });
  if (!result.ok || result.count !== state.clipboardJobIds.length) throw new Error('复制文件数量不符');
}

async function startExport() {
  if (!state.exportQueue.length || state.exportActive) return;
  if (state.exportMode === 'target_size') {
    const size = $('expTargetSizeMb').valueAsNumber;
    if (!Number.isFinite(size) || size < 1 || size > 500) {
      showToast('目标体积应为 1 至 500 MB');
      return;
    }
  }
  if (state.manualTrimMode) {
    const start = $('expTrimStart');
    const end = $('expTrimEnd');
    if (start.validity.badInput || end.validity.badInput || start.valueAsNumber < 0 ||
        (end.value && end.valueAsNumber <= Number(start.value) + 0.1)) {
      showToast('开始时间不能小于 0，结束时间须比开始时间晚 0.1 秒以上');
      return;
    }
  }
  const requests = state.exportQueue.map(buildExportRequest);
  const total = requests.length;
  state.exportActive = true;
  state.exportCancelRequested = false;
  state.clipboardJobIds = [];
  state.lastExportedPath = '';
  $('exportProgressBox').classList.remove('hidden');
  $('exportDoneActions').classList.add('hidden');
  $('btnStartExport').disabled = true;
  const cancel = $('btnCancelExport');
  cancel.classList.remove('hidden');
  const body = document.querySelector('#exportModal .modal-body');
  body.inert = true;
  let prefix = '';
  try {
    let job;
    for (const [index, request] of requests.entries()) {
      prefix = total > 1 ? `[${index + 1}/${total}] ` : '';
      const update = (pct, message) => {
        $('expProgressFill').style.width = `${pct}%`;
        $('expProgressPct').textContent = `${pct}%`;
        $('expProgressText').textContent = prefix + message;
      };
      update(0, `正在启动导出：${state.exportQueue[index].fileName}...`);
      cancel.disabled = true;
      const initial = await api('/api/export', { method: 'POST', body: JSON.stringify(request) });
      state.exportJobId = initial.jobId;
      cancel.disabled = false;
      job = await waitForExport(initial, update);
      state.exportJobId = null;
      update(job.progressPercent, job.message);
      if (job.state !== 'completed') return;
      state.lastExportedPath = job.outputPath;
      if (request.deferClipboard) state.clipboardJobIds.push(job.jobId);
      if (state.exportCancelRequested && index + 1 < total) {
        update(100, '当前项已完成，剩余任务已取消');
        return;
      }
    }
    cancel.disabled = true;
    if (state.clipboardJobIds.length) {
      try {
        await copyBatchToClipboard();
        job.copiedToClipboard = true;
      } catch (err) {
        $('expProgressText').textContent = `已导出 ${total} 个文件，复制失败：${err.message}。可点击“复制文件”重试。`;
        return;
      }
    }
    let ratioInfo = formatBytes(job.outputSizeBytes);
    if (job.sourceSizeBytes > 0 && job.outputSizeBytes < job.sourceSizeBytes && total === 1) {
      const saved = ((1 - job.outputSizeBytes / job.sourceSizeBytes) * 100).toFixed(1);
      ratioInfo = `${formatBytes(job.sourceSizeBytes)} → ${formatBytes(job.outputSizeBytes)}，节省 ${saved}%`;
    }
    const clipNote = job.copiedToClipboard
      ? ' · 已自动复制到剪贴板，可直接 Ctrl+V 发给微信/QQ（关闭小助手后自动清理临时文件）'
      : '';
    if (total > 1) {
      $('expProgressText').textContent = requests[0].outputToClipboard
        ? `批量导出完成（共 ${total} 个文件）${clipNote}`
        : `批量导出完成（共 ${total} 个文件）-> ${requests[0].outputDir}`;
    } else if (job.copiedToClipboard) {
      $('expProgressText').textContent = `${job.message} (${ratioInfo})`;
    } else {
      $('expProgressText').textContent = `${job.message} (${ratioInfo}) -> ${job.outputPath}`;
    }
    showToast(job.copiedToClipboard ? `已复制 ${total} 个文件到剪贴板` : `已导出 ${total} 个视频`);
  } catch (err) {
    $('expProgressText').textContent = prefix + err.message;
  } finally {
    state.exportJobId = null;
    state.exportActive = false;
    // 队列中断时，已经生成的临时文件仍可手动复制。
    if (state.clipboardJobIds.length && state.clipboardJobIds.length < total) {
      $('expProgressText').textContent += `，可复制已完成的 ${state.clipboardJobIds.length} 个文件。`;
    }
    $('exportDoneActions').classList.toggle('hidden', !state.lastExportedPath);
    body.inert = false;
    cancel.classList.add('hidden');
    $('btnStartExport').disabled = false;
  }
}

function openMigrateModal() {
  const s = state.status;
  $('migIniPath').textContent = s.settingsIniPath + (s.settingsIniExists ? '' : '（尚不存在，将自动创建）');
  $('migCurDir').textContent = s.activeVideoPath;
  $('migCountInfo').textContent = `${s.videoCount} 个视频（共 ${formatBytes(s.totalSizeBytes)}）`;
  $('migGameWarn').classList.toggle('hidden', !s.isGameRunning);
  $('migResultBox').classList.add('hidden');
  $('migrateModal').classList.remove('hidden');
}

async function executeMigrate() {
  const targetDir = $('migTargetDir').value.trim();
  if (!targetDir) { showToast('请先选择目标目录'); return; }
  const resBox = $('migResultBox');
  resBox.classList.add('hidden');
  $('btnExecuteMigrate').disabled = true;

  try {
    const res = await api('/api/migrate', {
      method: 'POST',
      body: JSON.stringify({
        targetDir,
        deleteSource: $('migDeleteSource').checked,
        forceWhileRunning: false
      })
    });
    resBox.className = 'result-box ok';
    resBox.textContent = res.message + (res.backupIniPath ? ` 配置备份：${res.backupIniPath}` : '');
    resBox.classList.remove('hidden');
    await loadAll();
  } catch (err) {
    resBox.className = 'result-box err';
    resBox.textContent = err.message;
    resBox.classList.remove('hidden');
  } finally {
    $('btnExecuteMigrate').disabled = false;
  }
}

async function openSettingsModal() {
  const s = state.settings;
  $('setFfmpegPath').value = s.customFfmpegPath || '';
  $('setExportDir').value = s.defaultExportDir || '';
  $('setNamingTemplate').value = s.namingTemplate || '{hero}_{date}_{alias}';
  $('setCustomVideoDir').value = s.customVideoDir || '';
  $('setDefaultTrimIntro').checked = s.defaultTrimIntro ?? false;
  $('setDefaultTrimOutro').checked = s.defaultTrimOutro ?? true;
  $('setDefaultOutroMode').value = s.defaultOutroMode || 'keep_logo';
  $('setDefaultIntroSec').value = s.defaultIntroSec ?? 5.2;
  $('setDefaultOutroKeepSec').value = s.defaultOutroKeepLogoSec ?? 4.5;
  $('setDefaultOutroFullSec').value = s.defaultOutroFullSec ?? 7.4;
  $('settingsModal').classList.remove('hidden');
  await refreshCacheInfo();
}

async function refreshCacheInfo() {
  try {
    const info = await api('/api/cache/info');
    $('setCacheInfo').textContent = `${info.thumbCount} 张封面 · 占用 ${formatBytes(info.thumbSizeBytes)}`;
  } catch {
    $('setCacheInfo').textContent = '获取失败';
  }
}

async function checkForAppUpdate() {
  if (state.checkingUpdate) return;
  state.checkingUpdate = true;
  const btn = $('btnCheckUpdate');
  const topBtn = $('btnTopCheckUpdate');
  const pill = $('appVersionPill');
  const hint = $('setUpdateHint');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '检查中...';
  }
  if (topBtn) {
    topBtn.disabled = true;
    topBtn.textContent = '检查中...';
  }
  if (pill) pill.disabled = true;
  if (hint) hint.textContent = '正在连接 GitHub 检查最新版本...';
  try {
    const res = await api('/api/update/check', { method: 'POST' });
    const msg = res?.message || '检查完成';
    if (hint) hint.textContent = msg;
    showToast(msg);
  } catch (err) {
    const msg = `检查更新失败：${err.message || '网络异常'}`;
    if (hint) hint.textContent = msg;
    showToast(msg);
  } finally {
    state.checkingUpdate = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = '检查更新';
    }
    if (topBtn) {
      topBtn.disabled = false;
      topBtn.textContent = '检查更新';
    }
    if (pill) pill.disabled = false;
  }
}

function openNeighborVideo(delta) {
  const list = getFilteredVideos();
  if (!state.currentVideo || !list.length) return;
  const idx = list.findIndex(x => x.id === state.currentVideo.id);
  if (idx < 0) return;
  const nextIdx = (idx + delta + list.length) % list.length;
  openPlayerModal(list[nextIdx]);
}

async function saveSettings() {
  const introVal = Number($('setDefaultIntroSec').value);
  const keepVal = Number($('setDefaultOutroKeepSec').value);
  const fullVal = Number($('setDefaultOutroFullSec').value);
  await api('/api/settings', {
    method: 'POST',
    body: JSON.stringify({
      customFfmpegPath: $('setFfmpegPath').value.trim(),
      defaultExportDir: $('setExportDir').value.trim(),
      namingTemplate: $('setNamingTemplate').value.trim() || '{hero}_{date}_{alias}',
      customVideoDir: $('setCustomVideoDir').value.trim(),
      defaultTrimIntro: $('setDefaultTrimIntro').checked,
      defaultIntroSec: Number.isFinite(introVal) && introVal >= 0 ? introVal : 5.2,
      defaultTrimOutro: $('setDefaultTrimOutro').checked,
      defaultOutroMode: $('setDefaultOutroMode').value || 'keep_logo',
      defaultOutroKeepLogoSec: Number.isFinite(keepVal) && keepVal >= 0 ? keepVal : 4.5,
      defaultOutroFullSec: Number.isFinite(fullVal) && fullVal >= 0 ? fullVal : 7.4
    })
  });
  $('settingsModal').classList.add('hidden');
  showToast('设置已保存');
  await loadAll();
}

async function openIniModal() {
  $('iniResultBox').classList.add('hidden');
  try {
    const cfg = await api('/api/ini/movie-export');
    $('iniFilePath').textContent = cfg.iniPath + (cfg.iniExists ? '' : '（尚不存在，保存时将自动创建）');
    $('iniCurVideoPath').textContent = cfg.videoPath || state.status?.defaultVideoPath || '默认游戏目录';
    $('iniGameWarn').classList.toggle('hidden', !cfg.isGameRunning);
    $('iniHeight').value = cfg.height || '';
    $('iniFps').value = cfg.fps || '';
    $('iniQuality').value = cfg.quality || '';
    $('iniSuperSample').value = cfg.superSample || '';
    $('iniType').value = cfg.type || '';
    $('iniUseHardware').value = cfg.useHardware || '';
    $('iniModal').classList.remove('hidden');
  } catch (err) {
    showToast(`读取配置失败：${err.message}`);
  }
}

function applyIniPreset(preset) {
  if (preset === 'balanced') {
    $('iniHeight').value = '1080';
    $('iniFps').value = '60';
    $('iniQuality').value = '3';
    $('iniSuperSample').value = '1';
    $('iniType').value = '0';
    $('iniUseHardware').value = '1';
  } else if (preset === 'ultra') {
    $('iniHeight').value = '1440';
    $('iniFps').value = '60';
    $('iniQuality').value = '3';
    $('iniSuperSample').value = '2';
    $('iniType').value = '0';
    $('iniUseHardware').value = '1';
  } else if (preset === 'lite') {
    $('iniHeight').value = '720';
    $('iniFps').value = '30';
    $('iniQuality').value = '2';
    $('iniSuperSample').value = '1';
    $('iniType').value = '0';
    $('iniUseHardware').value = '1';
  }
}

async function saveIniConfig() {
  const resBox = $('iniResultBox');
  resBox.classList.add('hidden');
  $('btnSaveIniConfig').disabled = true;
  try {
    const res = await api('/api/ini/movie-export', {
      method: 'POST',
      body: JSON.stringify({
        height: $('iniHeight').value,
        fps: $('iniFps').value,
        quality: $('iniQuality').value,
        superSample: $('iniSuperSample').value,
        type: $('iniType').value,
        useHardware: $('iniUseHardware').value
      })
    });
    resBox.className = 'result-box ok';
    resBox.textContent = res.message + (res.backupIniPath ? ` 备份文件：${res.backupIniPath}` : '');
    resBox.classList.remove('hidden');
    showToast('游戏导出画质配置已更新');
  } catch (err) {
    resBox.className = 'result-box err';
    resBox.textContent = err.message;
    resBox.classList.remove('hidden');
  } finally {
    $('btnSaveIniConfig').disabled = false;
  }
}

async function openMemoModal() {
  try {
    const data = await api('/api/memos/controls');
    state.controlMemos = data.memos || [];
    state.detectedBattleNetAccounts = data.detectedAccounts || [];
    renderDetectedBattleNetAccounts();
    if (state.controlMemos.length > 0) {
      const keep = state.controlMemos.find(m => m.id === state.activeMemoId) || state.controlMemos[0];
      loadMemoIntoEditor(keep);
    } else {
      startNewMemoForm();
    }
    renderMemoList();
    $('memoModal').classList.remove('hidden');
  } catch (err) {
    showToast(`加载账号备忘失败：${err.message}`);
  }
}

function renderDetectedBattleNetAccounts() {
  const wrap = $('memoDetectedWrap');
  const list = $('memoDetectedList');
  if (!state.detectedBattleNetAccounts.length) {
    wrap.classList.add('hidden');
    list.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  list.innerHTML = state.detectedBattleNetAccounts.map(acc =>
    `<button type="button" class="chip memo-detected-chip" data-acc="${escapeHtml(acc)}">+ ${escapeHtml(acc)}</button>`
  ).join('');
  list.querySelectorAll('.memo-detected-chip').forEach(btn => {
    btn.onclick = () => {
      const acc = btn.dataset.acc;
      const existing = state.controlMemos.find(m =>
        m.accountName.toLowerCase() === acc.toLowerCase() || m.battleTag.toLowerCase() === acc.toLowerCase());
      if (existing) {
        loadMemoIntoEditor(existing);
        renderMemoList();
      } else {
        startNewMemoForm(acc);
      }
    };
  });
}

function renderMemoList() {
  const container = $('memoAccountList');
  if (!state.controlMemos.length) {
    container.innerHTML = '<div class="hint-text">暂无本地账号备忘，点击上方“+ 新建备忘”开始记录。</div>';
    return;
  }
  container.innerHTML = state.controlMemos.map(m => {
    const edpi = Math.round((m.mouseDpi || 800) * (m.globalSensitivity || 4));
    return `<button type="button" class="memo-item ${m.id === state.activeMemoId ? 'active' : ''}" data-memo-id="${escapeHtml(m.id)}">
      <div class="memo-item-title">${escapeHtml(m.accountName || '未命名账号')}</div>
      <div class="memo-item-sub">DPI ${m.mouseDpi} × ${m.globalSensitivity} (eDPI ${edpi})</div>
    </button>`;
  }).join('');
  container.querySelectorAll('.memo-item').forEach(el => {
    el.onclick = () => {
      const found = state.controlMemos.find(x => x.id === el.dataset.memoId);
      if (found) {
        loadMemoIntoEditor(found);
        renderMemoList();
      }
    };
  });
}

function startNewMemoForm(presetAccount = '') {
  state.activeMemoId = '';
  loadMemoIntoEditor({
    id: '',
    accountName: presetAccount,
    battleTag: presetAccount.includes('#') ? presetAccount : '',
    mouseDpi: 800,
    globalSensitivity: 4.0,
    scopedSensitivity: '',
    crosshairType: '十字准星',
    crosshairColor: '绿色',
    crosshairThickness: '1',
    crosshairLength: '6',
    crosshairGap: '4',
    crosshairOpacity: '80',
    crosshairDotSize: '2',
    generalNotes: '',
    heroOverrides: []
  });
  renderMemoList();
}

function loadMemoIntoEditor(m) {
  state.activeMemoId = m.id || '';
  $('memoAccountName').value = m.accountName || '';
  $('memoBattleTag').value = m.battleTag || '';
  $('memoDpi').value = m.mouseDpi ?? 800;
  $('memoSens').value = m.globalSensitivity ?? 4.0;
  $('memoScopedSens').value = m.scopedSensitivity ?? '';
  $('memoChType').value = m.crosshairType || '十字准星';
  $('memoChColor').value = m.crosshairColor || '绿色';
  $('memoChThickness').value = m.crosshairThickness || '1';
  $('memoChLength').value = m.crosshairLength || '6';
  $('memoChGap').value = m.crosshairGap || '4';
  $('memoChOpacity').value = m.crosshairOpacity || '80';
  $('memoChDot').value = m.crosshairDotSize || '2';
  $('memoNotes').value = m.generalNotes || '';
  updateEdpiPreview();
  const rows = $('memoHeroRows');
  rows.innerHTML = '';
  (m.heroOverrides || []).forEach(addMemoHeroRow);
}

function updateEdpiPreview() {
  const dpi = Number($('memoDpi').value) || 0;
  const sens = Number($('memoSens').value) || 0;
  $('memoEdpiBadge').textContent = `eDPI: ${Math.round(dpi * sens)}`;
}

function addMemoHeroRow(item = {}) {
  const row = document.createElement('div');
  row.className = 'memo-hero-row';
  const heroOptions = ['<option value="">选择英雄</option>']
    .concat((state.heroes || []).map(h => `<option value="${escapeHtml(h)}" ${h === item.hero ? 'selected' : ''}>${escapeHtml(h)}</option>`))
    .join('');
  row.innerHTML = `
    <select class="select select-sm memo-hr-hero">${heroOptions}</select>
    <input type="number" step="0.05" class="input num-sm memo-hr-sens" placeholder="灵敏度" value="${item.sensitivity ?? ''}" />
    <input type="number" step="0.1" class="input num-sm memo-hr-scoped" placeholder="开镜%" value="${item.scopedSensitivity ?? ''}" />
    <input type="text" class="input num-sm memo-hr-ch" style="width:auto;" placeholder="准星备注" value="${escapeHtml(item.crosshairNote || '')}" />
    <input type="text" class="input num-sm memo-hr-key" style="width:auto;" placeholder="改键备注" value="${escapeHtml(item.keybindNote || '')}" />
    <button type="button" class="icon-btn memo-hr-del" title="移除">✕</button>
  `;
  row.querySelector('.memo-hr-del').onclick = () => row.remove();
  $('memoHeroRows').appendChild(row);
}

function collectMemoForm() {
  const heroOverrides = [...document.querySelectorAll('#memoHeroRows .memo-hero-row')]
    .map(r => ({
      hero: r.querySelector('.memo-hr-hero').value.trim(),
      sensitivity: r.querySelector('.memo-hr-sens').value ? Number(r.querySelector('.memo-hr-sens').value) : null,
      scopedSensitivity: r.querySelector('.memo-hr-scoped').value ? Number(r.querySelector('.memo-hr-scoped').value) : null,
      crosshairNote: r.querySelector('.memo-hr-ch').value.trim(),
      keybindNote: r.querySelector('.memo-hr-key').value.trim()
    }))
    .filter(x => x.hero);
  return {
    id: state.activeMemoId,
    accountName: $('memoAccountName').value.trim(),
    battleTag: $('memoBattleTag').value.trim(),
    mouseDpi: Number($('memoDpi').value) || 800,
    globalSensitivity: Number($('memoSens').value) || 4.0,
    scopedSensitivity: $('memoScopedSens').value ? Number($('memoScopedSens').value) : null,
    crosshairType: $('memoChType').value,
    crosshairColor: $('memoChColor').value.trim(),
    crosshairThickness: $('memoChThickness').value.trim(),
    crosshairLength: $('memoChLength').value.trim(),
    crosshairGap: $('memoChGap').value.trim(),
    crosshairOpacity: $('memoChOpacity').value.trim(),
    crosshairDotSize: $('memoChDot').value.trim(),
    generalNotes: $('memoNotes').value.trim(),
    heroOverrides
  };
}

async function saveCurrentMemo() {
  const payload = collectMemoForm();
  if (!payload.accountName) {
    showToast('请先填写账号名称或代号');
    return;
  }
  const res = await api('/api/memos/controls', { method: 'POST', body: JSON.stringify(payload) });
  state.activeMemoId = res.memo?.id || '';
  const data = await api('/api/memos/controls');
  state.controlMemos = data.memos || [];
  renderMemoList();
  showToast('已保存账号控制备忘（纯本地文件）');
}

async function deleteCurrentMemo() {
  if (!state.activeMemoId) {
    startNewMemoForm();
    return;
  }
  if (!confirm('确定删除这条账号备忘吗？')) return;
  await api(`/api/memos/controls?id=${encodeURIComponent(state.activeMemoId)}`, { method: 'DELETE' });
  const data = await api('/api/memos/controls');
  state.controlMemos = data.memos || [];
  if (state.controlMemos.length > 0) loadMemoIntoEditor(state.controlMemos[0]);
  else startNewMemoForm();
  renderMemoList();
  showToast('已删除备忘');
}

async function pickFolderInto(inputId) {
  const res = await api('/api/dialog/pick-folder', {
    method: 'POST',
    body: JSON.stringify({ initialDir: $(inputId).value.trim() })
  });
  if (res.path) $(inputId).value = res.path;
}

function closeModal(id) {
  if (id === 'playerModal') {
    const p = $('videoPlayer');
    p.pause();
    p.removeAttribute('src');
    p.load();
  }
  $(id).classList.add('hidden');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const OW_WEB_TOOL_GROUPS = [
  {
    title: '国服官方与战绩查询',
    items: [
      { name: '守望先锋国服官网', tag: '国服官方', cls: '', url: 'https://ow.blizzard.cn/', desc: '国服官方主页、版本更新补丁与最新活动公告。' },
      { name: '国服官方英雄榜（胜率/选取率）', tag: '国服官方', cls: '', url: 'https://ow.blizzard.cn/herolist/', desc: '官方国服各分段英雄胜率、登场率、KDA 数据榜（每日更新）。' },
      { name: '网易大神 · 守望先锋战绩工具', tag: '国服战绩', cls: '', url: 'https://ds.163.com/', desc: '绑定国服战网后可查个人生涯、逐局详细复盘、含金量评估与排行榜。' },
      { name: '国服官方新闻站', tag: '国服官方', cls: '', url: 'https://ow.blizzard.cn/news/', desc: '查看国服停服补偿说明、赛事公告、平衡性蓝贴汇总。' },
      { name: '暴雪官方英雄数据统计（繁中）', tag: '官方全球', cls: 'intl', url: 'https://overwatch.blizzard.com/zh-tw/rates/', desc: '暴雪国际服官方分大区/分地图英雄胜率与选取率面板。' }
    ]
  },
  {
    title: '第三方数据、角斗领域与工坊工具',
    items: [
      { name: 'OWTICS.GG Meta 数据站', tag: '国际服参考', cls: 'intl', url: 'https://owtics.gg/', desc: '按段位、模式与补丁统计全球英雄 Meta 强度梯度与趋势。' },
      { name: 'OW Hero Stats', tag: '国际服参考', cls: 'intl', url: 'https://owherostats.com/', desc: '全球英雄胜率、选取率与竞技 Ban 率榜单对比查询。' },
      { name: 'StadiumBuilds.io', tag: '角斗领域', cls: 'comm', url: 'https://stadiumbuilds.io/', desc: '角斗领域（Stadium）模式各英雄热门出装与威能流派分享。' },
      { name: 'Workshop.codes 工坊代码库', tag: '工坊代码', cls: 'comm', url: 'https://workshop.codes/', desc: '全球最全的练枪房（如 VAXTA）、身法跑酷与自定义模式代码站。' },
      { name: 'OverFast API（开源数据接口）', tag: '开源接口', cls: 'intl', url: 'https://overfast-api.tekrop.fr/', desc: '面向开发者的开源守望先锋英雄/地图/战绩 JSON API 文档。' }
    ]
  },
  {
    title: '中文核心社区与百科资料',
    items: [
      { name: 'NGA 守望先锋专区', tag: '中文社区', cls: 'comm', url: 'https://bbs.nga.cn/thread.php?fid=459', desc: '国服玩家攻略讨论、组队招募、赛事热议与工坊/外设经验贴。' },
      { name: '灰机 Wiki · 守望先锋中文资料库', tag: '中文百科', cls: 'comm', url: 'https://ow.huijiwiki.com/', desc: '全英雄详细数值、技能机制、国服回归版本历史与皮肤图鉴。' },
      { name: 'Liquipedia Overwatch', tag: '赛事百科', cls: 'intl', url: 'https://liquipedia.net/overwatch/Main_Page', desc: 'OWCS 全球与国服赛区赛程、战队阵容、选手与历届成绩查询。' }
    ]
  }
];

function openLinksModal() {
  const container = $('linksGridContainer');
  container.innerHTML = OW_WEB_TOOL_GROUPS.map(g => `
    <div>
      <div class="links-group-title">${escapeHtml(g.title)}</div>
      <div class="links-grid">
        ${g.items.map(item => `
          <div class="web-tool-card">
            <div class="web-tool-head">
              <span class="web-tool-name">${escapeHtml(item.name)}</span>
              <span class="web-tool-badge ${item.cls}">${escapeHtml(item.tag)}</span>
            </div>
            <div class="web-tool-desc">${escapeHtml(item.desc)}</div>
            <div class="web-tool-foot">
              <span class="web-tool-url" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</span>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-sm web-copy-btn" data-url="${escapeHtml(item.url)}">复制</button>
                <button type="button" class="btn btn-sm btn-accent web-open-btn" data-url="${escapeHtml(item.url)}">打开</button>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `).join('');

  container.querySelectorAll('.web-open-btn').forEach(btn => {
    btn.onclick = async () => {
      try {
        await api('/api/open-url', { method: 'POST', body: JSON.stringify({ url: btn.dataset.url }) });
      } catch (err) {
        showToast(`打开失败：${err.message}`);
      }
    };
  });
  container.querySelectorAll('.web-copy-btn').forEach(btn => {
    btn.onclick = async () => {
      await navigator.clipboard.writeText(btn.dataset.url);
      showToast('已复制网址到剪贴板');
    };
  });
  $('linksModal').classList.remove('hidden');
}

const STATS_MODULE_STORAGE_KEY = 'ow_active_module';
const STATS_HISTORY_STORAGE_KEY = 'ow_stats_history';

const DASHEN_SEASONS = [
  { value: '', label: '当前赛季（自动）' },
  { value: '26', label: '第 26 赛季' },
  { value: '25', label: '第 25 赛季' },
  { value: '24', label: '第 24 赛季' },
  { value: '23', label: '第 23 赛季' },
  { value: '22', label: '第 22 赛季' },
  { value: '21', label: '第 21 赛季' },
  { value: '20', label: '第 20 赛季' },
  { value: '19', label: '第 19 赛季' },
  { value: '18', label: '第 18 赛季' },
  { value: '17', label: '第 17 赛季' },
  { value: '16', label: '第 16 赛季' },
  { value: '15', label: '第 15 赛季（国服回归）' }
];

const CANONICAL_COMP_ROLES = [
  { key: 'tank', label: '重装', cls: 'role-tank', aliases: ['tank', '重装', '坦克'] },
  { key: 'damage', label: '输出', cls: 'role-damage', aliases: ['damage', 'offense', 'dps', '输出', '伤害'] },
  { key: 'support', label: '支援', cls: 'role-support', aliases: ['support', 'healer', '支援', '辅助'] },
  { key: 'open', label: '开放职责', cls: 'role-open', aliases: ['open', '开放职责', '开放', '自由'] }
];

const statsState = {
  auth: null,
  authReqSeq: 0,
  battleTag: '',
  gameMode: 'sport',
  season: null,
  lastQueryKey: '',
  customerToken: '',
  profile: null,
  page: 1,
  hasMore: false,
  matches: [],
  heroStats: [],
  activeSubtab: 'matches',
  heroQueueFilter: 'all',
  heroMetricMode: 'ave',
  matchResultFilter: 'all',
  matchRoleFilter: '',
  matchHeroQuery: '',
  heroSortKey: 'games',
  heroSortDir: 'desc',
  expandedMatchIds: new Set(),
  matchDetailCache: new Map(),
  loadingDetailIds: new Set(),
  detailErrors: new Map(),
  loadingPlayer: false,
  playerReqSeq: 0,
  queryEpoch: 0,
  lastSelfMode: false,
  friends: [],
  friendsAwards: [],
  friendsSort: 'match_cnt',
  friendsSearch: '',
  friendsLoaded: false,
  loadingFriends: false,
  friendsCollapsed: false,
  friendsReqSeq: 0,
  reportTimeType: 'sevenDays',
  reportRoleType: 'preset',
  reportData: null,
  reportLoaded: false,
  loadingReport: false,
  reportReqSeq: 0,
  billboardData: null,
  billboardLoaded: false,
  billboardToken: '',
  loadingBillboard: false,
  billboardReqSeq: 0,
  provinceName: '',
  provinceRoleType: 'preset',
  provinceData: null,
  provinceLoaded: false,
  loadingProvince: false,
  provinceReqSeq: 0,
  autoRefreshTimer: null,
  cooldownTimer: null
};

async function dashenApi(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    const err = new Error(data?.error || data?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function isStatsWorkspaceActive() {
  return state.activeModule === 'stats' && !document.hidden;
}

function switchModule(moduleName) {
  hidePotgContextMenu();
  const target = moduleName === 'stats' ? 'stats' : 'potg';
  state.activeModule = target;
  try { localStorage.setItem(STATS_MODULE_STORAGE_KEY, target); } catch { /* ignore */ }

  document.querySelectorAll('#moduleSwitcher .module-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.module === target);
  });
  $('potgWorkspace').classList.toggle('hidden', target !== 'potg');
  $('statsWorkspace').classList.toggle('hidden', target !== 'stats');

  if (target === 'stats') {
    $('statsQueryNotice').classList.add('hidden');
    renderStatsHistory();
    refreshStatsAuthStatus();
    syncStatsAutoRefresh();
  } else {
    stopStatsAutoRefresh(false);
    stopStatsCooldownTimer();
  }
}

function populateStatsSeasons() {
  const sel = $('statsSeasonSelect');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = DASHEN_SEASONS
    .map(s => `<option value="${escapeHtml(s.value)}">${escapeHtml(s.label)}</option>`)
    .join('');
  sel.value = prev && [...sel.options].some(o => o.value === prev) ? prev : '';
}

function getStatsHistory() {
  try {
    const raw = localStorage.getItem(STATS_HISTORY_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(x => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

function saveStatsHistory(tag) {
  const clean = String(tag || '').trim();
  if (!clean) return;
  const lower = clean.toLowerCase();
  const next = [clean, ...getStatsHistory().filter(x => x.toLowerCase() !== lower)].slice(0, 10);
  try { localStorage.setItem(STATS_HISTORY_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  renderStatsHistory();
}

function removeStatsHistory(tag) {
  const lower = String(tag || '').toLowerCase();
  const next = getStatsHistory().filter(x => x.toLowerCase() !== lower);
  try { localStorage.setItem(STATS_HISTORY_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  renderStatsHistory();
}

function renderStatsHistory() {
  const bar = $('statsHistoryBar');
  if (!bar) return;
  const list = getStatsHistory();
  if (!list.length) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `<span>最近查询：</span>` +
    list.map(tag => `
      <span class="stats-history-chip" data-tag="${escapeHtml(tag)}">
        <span class="stats-history-label">${escapeHtml(tag)}</span>
        <button type="button" class="stats-history-del" data-del-tag="${escapeHtml(tag)}" title="移除">×</button>
      </span>`).join('') +
    `<button type="button" class="chip" id="btnStatsClearHistory">清空记录</button>`;

  bar.querySelectorAll('.stats-history-chip').forEach(chip => {
    chip.onclick = (e) => {
      const delBtn = e.target.closest('.stats-history-del');
      if (delBtn) {
        e.stopPropagation();
        removeStatsHistory(delBtn.dataset.delTag);
        return;
      }
      const tag = chip.dataset.tag;
      if (!tag) return;
      $('statsBattleTagInput').value = tag;
      resetStatsQueryData();
      queryPlayerStats(1);
    };
  });
  const clearBtn = $('btnStatsClearHistory');
  if (clearBtn) {
    clearBtn.onclick = () => {
      try { localStorage.removeItem(STATS_HISTORY_STORAGE_KEY); } catch { /* ignore */ }
      renderStatsHistory();
    };
  }
}

function stopStatsCooldownTimer() {
  if (statsState.cooldownTimer) {
    clearInterval(statsState.cooldownTimer);
    statsState.cooldownTimer = null;
  }
}

function stopStatsAutoRefresh(uncheck = false) {
  if (statsState.autoRefreshTimer) {
    clearInterval(statsState.autoRefreshTimer);
    statsState.autoRefreshTimer = null;
  }
  if (uncheck && $('statsAutoRefreshChk')) {
    $('statsAutoRefreshChk').checked = false;
  }
}

function syncStatsAutoRefresh() {
  stopStatsAutoRefresh(false);
  if (!isStatsWorkspaceActive() || !$('statsAutoRefreshChk')?.checked) return;
  if (statsState.auth?.blocked403 || (statsState.auth?.cooldownRemainingSec || 0) > 0) {
    $('statsAutoRefreshChk').checked = false;
    return;
  }
  statsState.autoRefreshTimer = setInterval(() => {
    if (!isStatsWorkspaceActive() || !$('statsAutoRefreshChk')?.checked) {
      stopStatsAutoRefresh(false);
      return;
    }
    // 输入框中的新名字须由用户提交，定时器只刷新已展示的玩家。
    if (!statsState.profile || statsState.loadingPlayer || !statsState.auth?.authorized) return;
    if (getCurrentStatsQueryParams().queryKey !== statsState.lastQueryKey) return;
    queryPlayerStats(1, {
      silent: true,
      selfOverride: statsState.lastSelfMode,
      customerTokenOverride: statsState.customerToken
    });
  }, 15000);
}

function renderStatsAuthBanner() {
  const auth = statsState.auth;
  const banner = $('statsRateLimitBanner');
  if (!auth || (!auth.blocked403 && !(auth.cooldownRemainingSec > 0))) {
    banner.classList.add('hidden');
    banner.textContent = '';
    return;
  }
  const parts = [];
  if (auth.blocked403) parts.push('触发网易大神风控限制 (HTTP 403)');
  if (auth.cooldownRemainingSec > 0) parts.push(`冷却倒计时剩余 ${auth.cooldownRemainingSec} 秒`);
  banner.textContent = `警告：${parts.join('，')}。请暂停高频请求或重新扫码授权后再试，自动刷新已停止。`;
  banner.classList.remove('hidden');
}

function renderStatsAuthUi() {
  const auth = statsState.auth || {};
  const pill = $('statsAuthPill');
  const summary = $('statsAuthSummary');
  const logoutBtn = $('btnStatsLogout');

  if (auth.blocked403 || (auth.cooldownRemainingSec || 0) > 0) {
    pill.textContent = auth.blocked403 ? '风控受限 (403)' : `冷却中 (${auth.cooldownRemainingSec}s)`;
    pill.className = 'pill err';
  } else if (auth.authorized) {
    pill.textContent = '已授权';
    pill.className = 'pill ok';
  } else {
    pill.textContent = '未授权';
    pill.className = 'pill warn';
  }

  if (auth.authorized) {
    summary.innerHTML = `已授权 RoleId: <strong>${escapeHtml(auth.roleId || '-')}</strong> · Server: ${escapeHtml(auth.server || '1')} · Dts: ${escapeHtml(auth.dts || '2026')}${auth.savedBattleTag ? ` · 默认战网: <strong>${escapeHtml(auth.savedBattleTag)}</strong>` : ''}${auth.hasSelfCustomerToken ? ' · 本人令牌已缓存' : ''}`;
    logoutBtn.classList.remove('hidden');
  } else {
    summary.textContent = '当前未授权网易大神凭证，请点击“网易大神扫码登录”或展开“手动填凭证”。';
    logoutBtn.classList.add('hidden');
  }

  if (auth.savedBattleTag && !$('statsBattleTagInput').value.trim()) {
    $('statsBattleTagInput').value = auth.savedBattleTag;
  }
  if (auth.roleId && !$('statsManRoleId').value.trim()) $('statsManRoleId').value = auth.roleId;
  if (auth.dts) $('statsManDts').value = auth.dts;
  if (auth.server) $('statsManServer').value = auth.server;
  if (auth.savedBattleTag && !$('statsManBattleTag').value.trim()) $('statsManBattleTag').value = auth.savedBattleTag;

  renderStatsAuthBanner();

  const friendsSec = $('statsFriendsSection');
  if (friendsSec) {
    friendsSec.classList.toggle('hidden', !auth.authorized);
  }
  const quickActions = $('statsEmptyQuickActions');
  if (quickActions) {
    quickActions.classList.toggle('hidden', !auth.authorized);
  }
  if (!auth.authorized) {
    statsState.friends = [];
    statsState.friendsAwards = [];
    statsState.friendsLoaded = false;
    statsState.reportLoaded = false;
    statsState.reportData = null;
    statsState.billboardLoaded = false;
    statsState.billboardData = null;
    statsState.billboardToken = '';
    statsState.provinceLoaded = false;
    statsState.provinceData = null;
    renderStatsFriends();
  }
  if (!statsState.profile) {
    renderStatsResults();
  }
}

async function refreshStatsAuthStatus() {
  const requestId = ++statsState.authReqSeq;
  stopStatsCooldownTimer();
  try {
    const auth = await dashenApi('/api/dashen/auth-status');
    if (requestId !== statsState.authReqSeq) return;
    statsState.auth = auth;
    renderStatsAuthUi();
    if (auth.blocked403 || (auth.cooldownRemainingSec || 0) > 0) {
      stopStatsAutoRefresh(true);
    }
    if (auth.authorized && isStatsWorkspaceActive() && !statsState.friendsLoaded && !auth.blocked403 && !(auth.cooldownRemainingSec > 0)) {
      loadStatsFriends(false);
    }
    if ((auth.cooldownRemainingSec || 0) > 0 && isStatsWorkspaceActive()) {
      statsState.cooldownTimer = setInterval(() => {
        if (!isStatsWorkspaceActive() || !statsState.auth || statsState.auth.cooldownRemainingSec <= 0) {
          stopStatsCooldownTimer();
          if (statsState.auth && statsState.auth.cooldownRemainingSec <= 0) renderStatsAuthUi();
          return;
        }
        statsState.auth.cooldownRemainingSec = Math.max(0, statsState.auth.cooldownRemainingSec - 1);
        renderStatsAuthUi();
        if (statsState.auth.cooldownRemainingSec === 0) stopStatsCooldownTimer();
      }, 1000);
    }
  } catch (err) {
    if (requestId !== statsState.authReqSeq) return;
    $('statsAuthPill').textContent = '状态获取失败';
    $('statsAuthPill').className = 'pill err';
    $('statsAuthSummary').textContent = `无法获取授权状态：${err.message}`;
  }
}

function safeImageUrl(url) {
  const s = String(url || '').trim();
  if (s.startsWith('https://') || s.startsWith('http://') || (s.startsWith('/') && !s.startsWith('//'))) return s;
  return '';
}

function formatNumber(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n).toLocaleString('zh-CN') : '0';
}

function formatDurationSec(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return '-';
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}分${String(rem).padStart(2, '0')}秒`;
}

function formatPlayTimeHoursMin(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return '0m';
  const totalMin = Math.round(s / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatObjectiveSec(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return '0s';
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}:${String(rem).padStart(2, '0')}` : `${rem}s`;
}

function formatMatchTime(ts) {
  if (ts === null || ts === undefined || ts === '') return '-';
  let d = null;
  const num = Number(ts);
  if (Number.isFinite(num) && num > 0) {
    d = new Date(num < 1e12 ? num * 1000 : num);
  } else {
    const parsed = new Date(String(ts));
    if (!Number.isNaN(parsed.getTime())) d = parsed;
  }
  if (!d || Number.isNaN(d.getTime())) return String(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatRelativeTime(ts) {
  if (ts === null || ts === undefined || ts === '') return '';
  const num = Number(ts);
  const ms = Number.isFinite(num) && num > 0 ? (num < 1e12 ? num * 1000 : num) : new Date(String(ts)).getTime();
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}天前`;
  return '';
}

function normalizeWinRateNum(val, wins, losses, assumePercent = false) {
  if (typeof val === 'string' && val.includes('%')) {
    const p = parseFloat(val);
    return Number.isFinite(p) ? p : null;
  }
  const n = (val === null || val === undefined || val === '') ? NaN : Number(val);
  const w = Number(wins) || 0;
  const l = Number(losses) || 0;
  if (!Number.isFinite(n)) {
    return w + l > 0 ? (w / (w + l)) * 100 : null;
  }
  if (!assumePercent && wins !== undefined && losses !== undefined && n > 0 && n <= 1 && w + l > 0 && Math.abs(n - w / (w + l)) < 0.08) {
    return n * 100;
  }
  return n;
}

function formatWinRate(val, wins, losses, assumePercent = false) {
  if (typeof val === 'string' && val.includes('%')) return val;
  const pct = normalizeWinRateNum(val, wins, losses, assumePercent);
  return pct !== null ? `${pct.toFixed(1)}%` : '-';
}

function classifyMatchResult(m) {
  const text = `${m?.resultText || ''} ${m?.result ?? ''}`.trim();
  if (/平|draw|tie/i.test(text) || m?.result === 0 || m?.result === '0') return 'draw';
  if (/胜|win/i.test(text) || m?.result === 1 || m?.result === '1') return 'win';
  if (/负|败|loss|lose|defeat/i.test(text) || m?.result === -1 || m?.result === '-1' || m?.result === 2 || m?.result === '2') return 'loss';
  return 'draw';
}

function rankTierClass(rankText, isRanked) {
  const t = String(rankText || '').trim();
  if (isRanked === false || !t || /未定级|unranked/i.test(t)) return 'tier-unranked';
  if (/500|top/i.test(t)) return 'tier-top500';
  if (/英杰|champion/i.test(t)) return 'tier-champion';
  if (/宗师|grandmaster/i.test(t)) return 'tier-grandmaster';
  if (/大师|master/i.test(t)) return 'tier-master';
  if (/钻石|diamond/i.test(t)) return 'tier-diamond';
  if (/白金|铂金|platinum/i.test(t)) return 'tier-platinum';
  if (/黄金|gold/i.test(t)) return 'tier-gold';
  if (/白银|silver/i.test(t)) return 'tier-silver';
  if (/青铜|bronze/i.test(t)) return 'tier-bronze';
  return '';
}

function renderRankBadge(rankText, isRanked) {
  const text = (isRanked === false || !rankText) ? '未定级' : rankText;
  const cls = rankTierClass(text, isRanked);
  return `<span class="rank-badge ${cls}">${escapeHtml(text)}</span>`;
}

function setStatsGameMode(mode) {
  const target = String(mode || '').toLowerCase() === 'leisure' ? 'leisure' : 'sport';
  statsState.gameMode = target;
  document.querySelectorAll('#statsModeToggle .mode-seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === target);
  });
}

function getCurrentStatsQueryParams() {
  const battleTag = $('statsBattleTagInput').value.trim();
  const gameMode = statsState.gameMode || 'sport';
  const rawSeason = $('statsSeasonSelect').value.trim();
  const parsedSeason = rawSeason === '' ? null : Number(rawSeason);
  const season = Number.isInteger(parsedSeason) && parsedSeason >= 15 && parsedSeason <= 26 ? parsedSeason : null;
  const queryKey = `${battleTag}|${gameMode}|${season ?? ''}`;
  return { battleTag, gameMode, season, queryKey };
}

function resetStatsQueryData(clearProfile = true) {
  statsState.queryEpoch++;
  statsState.page = 1;
  statsState.hasMore = false;
  statsState.matches = [];
  statsState.heroStats = [];
  statsState.expandedMatchIds.clear();
  statsState.matchDetailCache.clear();
  statsState.loadingDetailIds.clear();
  statsState.detailErrors.clear();
  statsState.matchResultFilter = 'all';
  statsState.matchRoleFilter = '';
  statsState.matchHeroQuery = '';
  if (clearProfile) {
    statsState.profile = null;
    statsState.customerToken = '';
    statsState.battleTag = '';
    statsState.lastQueryKey = '';
    statsState.lastSelfMode = false;
  }
  document.querySelectorAll('#statsMatchResultToggle .stats-res-filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.resFilter === 'all');
  });
  if ($('statsMatchRoleFilter')) $('statsMatchRoleFilter').value = '';
  if ($('statsMatchHeroSearch')) $('statsMatchHeroSearch').value = '';
  const overviewNoticeEl = $('statsOverviewNotice');
  if (overviewNoticeEl) {
    overviewNoticeEl.textContent = '';
    overviewNoticeEl.classList.add('hidden');
  }
}

function handleStatsRateLimitError(err) {
  if (err?.status === 403 || err?.status === 429) {
    stopStatsAutoRefresh(true);
    refreshStatsAuthStatus();
  } else if (err?.status === 401) {
    refreshStatsAuthStatus();
  }
}

function queryDashenPlayer(customerToken, battleTag) {
  const tag = String(battleTag || '').trim();
  const tok = String(customerToken || '').trim();
  if (!tag && !tok) {
    showToast('该玩家缺少可用的查询标识');
    return;
  }
  $('statsBattleTagInput').value = tag;
  resetStatsQueryData(true);
  if (statsState.activeSubtab === 'report' || statsState.activeSubtab === 'billboard') {
    setStatsSubTab('matches');
  }
  queryPlayerStats(1, {
    append: false,
    customerTokenOverride: tok,
    battleTagOverride: tag
  });
  $('statsWorkspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function queryPlayerByCustomerToken(customerToken, battleTag) {
  return queryDashenPlayer(customerToken, battleTag);
}

function renderStatsFriends() {
  const countEl = $('statsFriendsCount');
  const bodyEl = $('statsFriendsBody');
  const toggleBtn = $('btnStatsToggleFriends');
  const awardsEl = $('statsFriendsAwards');
  const gridEl = $('statsFriendsGrid');
  if (!gridEl) return;

  if (bodyEl) bodyEl.classList.toggle('hidden', Boolean(statsState.friendsCollapsed));
  if (toggleBtn) toggleBtn.textContent = statsState.friendsCollapsed ? '展开' : '收起';

  if (awardsEl) {
    const awards = Array.isArray(statsState.friendsAwards) ? statsState.friendsAwards : [];
    if (!awards.length) {
      awardsEl.classList.add('hidden');
      awardsEl.innerHTML = '';
    } else {
      awardsEl.classList.remove('hidden');
      awardsEl.innerHTML = awards.map(a => {
        const tag = String(a.battleTag || '').trim() || '-';
        const token = String(a.customerToken || '').trim();
        const iconUrl = safeImageUrl(a.iconUrl);
        const initials = tag.slice(0, 2).toUpperCase();
        return `
          <button type="button" class="stats-award-card" data-customer-token="${escapeHtml(token)}" data-battle-tag="${escapeHtml(tag)}" title="点击查询 ${escapeHtml(tag)} 战绩">
            <div class="stats-friend-avatar-wrap">
              ${iconUrl ? `<img class="stats-friend-avatar" src="${escapeHtml(iconUrl)}" alt="${escapeHtml(tag)}" onerror="this.classList.add('hidden');this.nextElementSibling?.classList.remove('hidden');" />` : ''}
              <div class="stats-friend-avatar-fallback ${iconUrl ? 'hidden' : ''}">${escapeHtml(initials)}</div>
            </div>
            <div class="stats-friend-info">
              <div class="stats-award-badge">${escapeHtml(a.awardTitle || '好友之最')}</div>
              <div class="stats-friend-tag">${escapeHtml(tag)}</div>
              <div class="stats-award-val">${escapeHtml(a.valueText || '-')}</div>
            </div>
          </button>`;
      }).join('');
      awardsEl.querySelectorAll('.stats-award-card').forEach(card => {
        card.onclick = () => {
          const tok = card.dataset.customerToken || '';
          const tag = card.dataset.battleTag || '';
          queryDashenPlayer(tok, tag === '-' ? '' : tag);
        };
      });
    }
  }

  const allFriends = Array.isArray(statsState.friends) ? statsState.friends : [];
  const searchQuery = String($('statsFriendsSearch')?.value ?? statsState.friendsSearch ?? '').trim().toLowerCase();
  const filteredFriends = searchQuery
    ? allFriends.filter(f => {
      const hay = `${f.battleTag || ''} ${f.name || ''} ${f.nickName || ''} ${f.title || ''}`.toLowerCase();
      return hay.includes(searchQuery);
    })
    : allFriends;

  if (countEl) {
    countEl.textContent = searchQuery && allFriends.length
      ? `${filteredFriends.length}/${allFriends.length}`
      : String(allFriends.length);
  }

  if (statsState.loadingFriends && !allFriends.length) {
    gridEl.innerHTML = '<div class="hint-text">正在加载国服好友列表...</div>';
    return;
  }
  if (!allFriends.length) {
    gridEl.innerHTML = '<div class="hint-text">暂无好友战绩数据（可点击“加载/刷新好友”重试）</div>';
    return;
  }
  if (!filteredFriends.length) {
    gridEl.innerHTML = '<div class="hint-text">没有符合筛选条件的好友</div>';
    return;
  }

  gridEl.innerHTML = filteredFriends.map(f => {
    const tag = String(f.battleTag || f.name || f.nickName || '').trim() || '-';
    const token = String(f.customerToken || '').trim();
    const iconUrl = safeImageUrl(f.iconUrl || f.avatarUrl);
    const w = Number(f.wins ?? f.winCount) || 0;
    const l = Number(f.losses) || 0;
    const games = f.games != null ? Number(f.games) : (f.totalGames != null ? Number(f.totalGames) : (f.matchCount != null ? Number(f.matchCount) : (w + l)));
    const wrText = formatWinRate(f.winRate, w, l);
    const playTimeSec = Number(f.playTimeSec) || 0;
    const streak = Number(f.maxWinningStreak) || 0;
    const initials = tag.slice(0, 2).toUpperCase();
    return `
      <button type="button" class="stats-friend-card" data-customer-token="${escapeHtml(token)}" data-battle-tag="${escapeHtml(tag)}" title="点击直接查询 ${escapeHtml(tag)} 战绩">
        <div class="stats-friend-avatar-wrap">
          ${iconUrl ? `<img class="stats-friend-avatar" src="${escapeHtml(iconUrl)}" alt="${escapeHtml(tag)}" onerror="this.classList.add('hidden');this.nextElementSibling?.classList.remove('hidden');" />` : ''}
          <div class="stats-friend-avatar-fallback ${iconUrl ? 'hidden' : ''}">${escapeHtml(initials)}</div>
        </div>
        <div class="stats-friend-info">
          <div class="stats-friend-tag">${escapeHtml(tag)}${f.title ? ` <span class="hint-text">· ${escapeHtml(f.title)}</span>` : ''}</div>
          <div class="stats-friend-meta">
            <span>${escapeHtml(String(Number.isFinite(games) ? games : 0))} 场</span>
            <span>胜率 ${escapeHtml(wrText)}</span>
            ${playTimeSec > 0 ? `<span>${escapeHtml(formatPlayTimeHoursMin(playTimeSec))}</span>` : ''}
            ${streak > 0 ? `<span>${escapeHtml(String(streak))}连胜</span>` : ''}
          </div>
        </div>
      </button>`;
  }).join('');

  gridEl.querySelectorAll('.stats-friend-card').forEach(card => {
    card.onclick = () => {
      const tok = card.dataset.customerToken || '';
      const tag = card.dataset.battleTag || '';
      queryDashenPlayer(tok, tag === '-' ? '' : tag);
    };
  });
}

async function loadStatsFriends(force = false) {
  if (!statsState.auth?.authorized) {
    if (force) showToast('请先完成网易大神扫码登录或手动填入凭证');
    return;
  }
  if (!force && statsState.friendsLoaded) {
    renderStatsFriends();
    return;
  }

  const reqId = ++statsState.friendsReqSeq;
  statsState.loadingFriends = true;
  const loadBtn = $('btnStatsLoadFriends');
  const statusEl = $('statsFriendsStatus');
  if (loadBtn) loadBtn.disabled = true;
  if (statusEl) statusEl.textContent = '正在加载好友...';
  renderStatsFriends();

  try {
    const params = getCurrentStatsQueryParams();
    const sortKey = $('statsFriendsSort')?.value || statsState.friendsSort || 'match_cnt';
    statsState.friendsSort = sortKey;
    const qs = new URLSearchParams({ gameMode: params.gameMode, sortKey });
    if (params.season !== null) qs.set('season', String(params.season));
    const data = await dashenApi(`/api/dashen/friends?${qs.toString()}`);
    if (reqId !== statsState.friendsReqSeq || !statsState.auth?.authorized) return;
    const friends = Array.isArray(data) ? data : (Array.isArray(data?.friends) ? data.friends : []);
    const awards = Array.isArray(data?.awards) ? data.awards : [];
    statsState.friends = friends;
    statsState.friendsAwards = awards;
    statsState.friendsLoaded = true;
    if (statusEl) {
      statusEl.textContent = data?.notice ? String(data.notice) : `已加载 ${friends.length} 位好友`;
    }
  } catch (err) {
    if (reqId !== statsState.friendsReqSeq) return;
    handleStatsRateLimitError(err);
    if (statusEl) statusEl.textContent = `加载失败：${err.message}`;
  } finally {
    if (reqId === statsState.friendsReqSeq) {
      statsState.loadingFriends = false;
      if (loadBtn) loadBtn.disabled = false;
      renderStatsFriends();
    }
  }
}

function mergeMatches(first, second) {
  const seen = new Set();
  const result = [];
  for (const match of [...first, ...second]) {
    const key = match.matchId
      ? `id:${match.matchId}`
      : JSON.stringify([match.beginTs, match.mapName, match.heroName, match.gameMode, match.result]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(match);
  }
  return result;
}

async function queryPlayerStats(targetPage = 1, { append = false, silent = false, refresh = false, customerTokenOverride = null, battleTagOverride = null, selfOverride = false } = {}) {
  const params = getCurrentStatsQueryParams();
  const battleTag = battleTagOverride !== null ? String(battleTagOverride).trim() : params.battleTag;
  const effectiveKey = `${battleTag}|${params.gameMode}|${params.season ?? ''}`;

  let customerToken = '';
  if (customerTokenOverride !== null) {
    customerToken = String(customerTokenOverride).trim();
  } else if (statsState.customerToken && statsState.battleTag && battleTag.toLowerCase() === statsState.battleTag.toLowerCase()) {
    customerToken = statsState.customerToken;
  }

  if (!battleTag && !customerToken && !selfOverride) {
    if (!silent) showToast('请输入战网 BattleTag，例如 Player#12345');
    return;
  }
  if (statsState.loadingPlayer && silent) return;

  const paramsChanged = statsState.lastQueryKey && statsState.lastQueryKey !== effectiveKey;
  const preservePages = (silent || refresh) && !paramsChanged && Boolean(statsState.profile);
  if (!append || paramsChanged) {
    if (paramsChanged) {
      resetStatsQueryData(true);
    } else if (targetPage === 1 && !preservePages) {
      resetStatsQueryData(false);
    }
    targetPage = 1;
    append = false;
  }

  statsState.lastSelfMode = Boolean(selfOverride);
  const reqId = ++statsState.playerReqSeq;
  statsState.loadingPlayer = true;
  const queryBtn = $('btnStatsQuery');
  const selfBtn = $('btnStatsQuerySelf');
  const moreBtn = $('btnStatsLoadMore');
  const refreshNowBtn = $('btnStatsRefreshNow');
  queryBtn.disabled = true;
  if (selfBtn) selfBtn.disabled = true;
  moreBtn.disabled = true;
  if (refreshNowBtn) refreshNowBtn.disabled = true;
  if (!silent) {
    $('statsQueryNotice').classList.add('hidden');
    if (!append) {
      const overviewNoticeEl = $('statsOverviewNotice');
      if (overviewNoticeEl) {
        overviewNoticeEl.textContent = '';
        overviewNoticeEl.classList.add('hidden');
      }
    }
    $('statsFooterStatus').textContent = append ? `正在加载第 ${targetPage} 页对局...` : '正在查询战绩...';
  }

  try {
    const data = await dashenApi('/api/dashen/player', {
      method: 'POST',
      body: JSON.stringify({
        battleTag,
        customerToken: customerToken || '',
        gameMode: params.gameMode,
        season: params.season,
        page: targetPage,
        refresh,
        self: Boolean(selfOverride)
      })
    });

    if (reqId !== statsState.playerReqSeq || !statsState.auth?.authorized) return;

    const inputChanged = params.queryKey !== getCurrentStatsQueryParams().queryKey;
    if (silent && inputChanged) return;
    statsState.battleTag = data.battleTag || battleTag;
    if (!inputChanged && statsState.battleTag) $('statsBattleTagInput').value = statsState.battleTag;
    setStatsGameMode(data.gameMode || params.gameMode);
    const resolvedSeason = data.season ?? params.season;
    statsState.season = resolvedSeason;
    const seasonSel = $('statsSeasonSelect');
    if (seasonSel) {
      const targetVal = resolvedSeason != null ? String(resolvedSeason) : '';
      if ([...seasonSel.options].some(o => o.value === targetVal) && seasonSel.value !== targetVal) {
        seasonSel.value = targetVal;
      }
    }
    statsState.lastQueryKey = `${statsState.battleTag}|${statsState.gameMode}|${statsState.season ?? ''}`;
    const nextToken = data.customerToken || customerToken || '';
    if (statsState.billboardToken !== nextToken) {
      statsState.billboardLoaded = false;
    }
    statsState.customerToken = nextToken;
    if (!append) {
      statsState.profile = data;
      statsState.heroStats = Array.isArray(data.heroStats) ? data.heroStats : [];
    }

    const incoming = Array.isArray(data.matches) ? data.matches : [];
    if (append) {
      statsState.matches = mergeMatches(statsState.matches, incoming);
    } else if (preservePages) {
      // 刷新首页时保留已经加载的旧对局，重叠记录使用新数据。
      statsState.matches = mergeMatches(incoming, statsState.matches);
    } else {
      statsState.matches = incoming;
    }
    if (!preservePages || statsState.page === 1) {
      statsState.page = targetPage;
      statsState.hasMore = Boolean(data.hasMore);
    }

    if (!silent && statsState.battleTag) {
      saveStatsHistory(statsState.battleTag);
    }

    $('statsQueryNotice').classList.add('hidden');
    renderStatsResults();
    $('statsFooterStatus').textContent = data.fromCache
      ? '本次读取缓存（有效期 5 分钟）'
      : `最近查询：${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
  } catch (err) {
    if (reqId !== statsState.playerReqSeq) return;
    handleStatsRateLimitError(err);
    if (silent && params.queryKey !== getCurrentStatsQueryParams().queryKey) return;
    $('statsQueryNotice').textContent = `查询失败：${err.message}`;
    $('statsQueryNotice').classList.remove('hidden');
    $('statsFooterStatus').textContent = `查询出错：${err.message}`;
  } finally {
    if (reqId === statsState.playerReqSeq) {
      statsState.loadingPlayer = false;
      queryBtn.disabled = false;
      if (selfBtn) selfBtn.disabled = false;
      moreBtn.disabled = false;
      if (refreshNowBtn) refreshNowBtn.disabled = false;
    }
  }
}

function setStatsSubTab(tab) {
  const validTabs = ['matches', 'heroes', 'report', 'billboard'];
  const target = validTabs.includes(tab) ? tab : 'matches';
  statsState.activeSubtab = target;
  document.querySelectorAll('#statsSubTabs .stats-subtab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.subtab === target);
  });
  $('statsMatchesPane').classList.toggle('hidden', target !== 'matches');
  $('statsHeroesPane').classList.toggle('hidden', target !== 'heroes');
  $('statsReportPane')?.classList.toggle('hidden', target !== 'report');
  $('statsBillboardPane')?.classList.toggle('hidden', target !== 'billboard');
  $('statsMatchCountHint').classList.toggle('hidden', target !== 'matches');

  if (target === 'report') {
    if (!statsState.auth?.authorized) {
      renderStatsShareReport();
    } else if (!statsState.reportLoaded) {
      loadDashenShareReport(false);
    } else {
      renderStatsShareReport();
    }
  } else if (target === 'billboard') {
    if (!statsState.auth?.authorized) {
      renderStatsHeroBillboard();
      renderStatsProvinceRank();
    } else {
      if (!statsState.billboardLoaded || statsState.billboardToken !== (statsState.customerToken || '')) {
        loadDashenHeroBillboard(false);
      } else {
        renderStatsHeroBillboard();
      }
      if (!statsState.provinceLoaded) {
        loadDashenProvinceRank(false);
      } else {
        renderStatsProvinceRank();
      }
    }
  }
}

function switchStatsSubtab(tab) {
  return setStatsSubTab(tab);
}

function matchCanonicalRole(roleRanks, canonical) {
  if (!Array.isArray(roleRanks)) return null;
  for (const r of roleRanks) {
    const k = String(r.roleKey || '').trim().toLowerCase();
    const n = String(r.roleName || '').trim().toLowerCase();
    if (canonical.aliases.includes(k) || canonical.aliases.includes(n)) return r;
  }
  return null;
}

function renderOverviewInsights(p) {
  const grid = $('statsOverviewInsightsGrid');
  const benchEl = $('statsBenchmarkCard');
  const metaEl = $('statsMetaInsightsCard');
  if (!grid || !benchEl || !metaEl) return;

  const summary = p?.summary;
  const recentForm = p?.recentForm;
  const frequentHeroes = Array.isArray(p?.frequentHeroes) ? p.frequentHeroes : [];
  const provinceRanks = Array.isArray(p?.provinceRanks) ? p.provinceRanks : [];
  const socialStats = p?.socialStats && typeof p.socialStats === 'object' ? p.socialStats : null;

  const hasSummary = Boolean(summary && (summary.matchSum > 0 || summary.aveKill > 0 || summary.aveHeroDamage > 0 || summary.maxKill > 0));
  const hasRecent = Boolean(recentForm && (recentForm.roleName || recentForm.winRate != null || recentForm.aveKill > 0));
  const socialEntries = socialStats ? Object.entries(socialStats) : [];

  if (!hasSummary && !hasRecent && !frequentHeroes.length && !provinceRanks.length && !socialEntries.length) {
    grid.classList.add('hidden');
    benchEl.innerHTML = '';
    metaEl.innerHTML = '';
    return;
  }

  grid.classList.remove('hidden');

  if (!hasSummary) {
    benchEl.innerHTML = `<div class="stats-insights-title">同段位基准对比</div><div class="hint-text">暂无场均基准数据</div>`;
  } else {
    const pDeath = Number(summary.aveDeath) || 0;
    const sDeath = Number(summary.serverDeath) || 0;
    const hasBench = [summary.serverKill, summary.serverDeath, summary.serverDamage, summary.serverCure, summary.serverResistDamage].some(v => Number(v) > 0);
    const axes = [
      { label: '消灭', pVal: Number(summary.aveKill) || 0, sVal: Number(summary.serverKill) || 0, fmt: v => v.toFixed(1) },
      { label: '输出', pVal: Number(summary.aveHeroDamage) || 0, sVal: Number(summary.serverDamage) || 0, fmt: formatNumber },
      { label: '治疗', pVal: Number(summary.aveCure) || 0, sVal: Number(summary.serverCure) || 0, fmt: formatNumber },
      { label: '抵挡', pVal: Number(summary.aveResistDamage) || 0, sVal: Number(summary.serverResistDamage) || 0, fmt: formatNumber },
      { label: '生存', pVal: Math.max(0, 10 - pDeath), sVal: hasBench ? Math.max(0, 10 - sDeath) : 0, fmt: () => `${pDeath.toFixed(1)}死`, sFmt: () => (hasBench ? `${sDeath.toFixed(1)}死` : '-') }
    ];
    const cx = 120;
    const cy = 108;
    const radius = 66;
    const getPt = (idx, ratio) => {
      const ang = -Math.PI / 2 + (idx * 2 * Math.PI) / 5;
      return [cx + Math.cos(ang) * radius * ratio, cy + Math.sin(ang) * radius * ratio];
    };
    const ringPolys = [0.33, 0.66, 1].map(r => {
      const pts = axes.map((_, i) => getPt(i, r).map(n => n.toFixed(1)).join(',')).join(' ');
      return `<polygon points="${pts}" fill="none" stroke="#25324a" stroke-width="1" />`;
    }).join('');
    const axisLines = axes.map((a, i) => {
      const [x2, y2] = getPt(i, 1);
      const [lx, ly] = getPt(i, 1.24);
      return `
        <line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#25324a" stroke-width="1" />
        <text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" fill="#9fb0c9" font-size="11" font-weight="600">${escapeHtml(a.label)}</text>`;
    }).join('');
    const pPts = [];
    const sPts = [];
    axes.forEach((a, i) => {
      const maxScale = Math.max(a.pVal, a.sVal, 1) * 1.15;
      const pR = Math.min(1, Math.max(0.06, a.pVal / maxScale));
      const sR = Math.min(1, Math.max(0.06, a.sVal / maxScale));
      pPts.push(getPt(i, pR).map(n => n.toFixed(1)).join(','));
      sPts.push(getPt(i, sR).map(n => n.toFixed(1)).join(','));
    });

    const rowsHtml = axes.map(a => {
      const diff = a.pVal - a.sVal;
      const pct = a.sVal > 0 ? (diff / a.sVal) * 100 : 0;
      const cls = Math.abs(pct) < 1 ? 'neu' : (diff > 0 ? 'pos' : 'neg');
      const deltaText = a.sVal > 0 ? `${diff >= 0 ? '+' : ''}${pct.toFixed(0)}%` : '-';
      const pStr = a.fmt(a.pVal);
      const sStr = a.sFmt ? a.sFmt(a.sVal) : a.fmt(a.sVal);
      return `
        <div class="stats-bench-row">
          <span class="stats-bench-label">${escapeHtml(a.label)}</span>
          <span class="stats-bench-vals">${escapeHtml(pStr)} <span>/ 均 ${escapeHtml(sStr)}</span></span>
          <span class="stats-bench-delta ${cls}">${escapeHtml(deltaText)}</span>
        </div>`;
    }).join('');

    benchEl.innerHTML = `
      <div class="stats-insights-title">
        <span>同段位基准对比</span>
        <span class="hint-text">橙色: 本人场均${hasBench ? ' · 虚线: 同段位均值' : ''}</span>
      </div>
      <div class="stats-radar-wrap">
        <svg viewBox="0 0 240 210" class="stats-radar-svg" aria-label="五维基准雷达图">
          ${ringPolys}
          ${axisLines}
          ${hasBench ? `<polygon points="${sPts.join(' ')}" fill="rgba(56, 189, 248, 0.12)" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="4 3" />` : ''}
          <polygon points="${pPts.join(' ')}" fill="rgba(249, 158, 26, 0.24)" stroke="#f99e1a" stroke-width="2" />
        </svg>
        <div class="stats-bench-rows">${rowsHtml}</div>
      </div>
      <div class="stats-record-strip">
        <span>赛季单局最高：</span>
        <span class="stats-meta-chip">消灭 <strong>${escapeHtml(formatNumber(summary.maxKill ?? 0))}</strong></span>
        <span class="stats-meta-chip">伤害 <strong>${escapeHtml(formatNumber(summary.maxDamage ?? 0))}</strong></span>
        <span class="stats-meta-chip">治疗 <strong>${escapeHtml(formatNumber(summary.maxCure ?? 0))}</strong></span>
        <span class="stats-meta-chip">抵挡 <strong>${escapeHtml(formatNumber(summary.maxResistDamage ?? 0))}</strong></span>
      </div>`;
  }

  const metaBlocks = [];
  if (hasRecent) {
    const rfWins = recentForm.wins != null ? Number(recentForm.wins) : undefined;
    const rfLosses = recentForm.losses != null ? Number(recentForm.losses) : (rfWins !== undefined && recentForm.games != null ? Math.max(0, Number(recentForm.games) - rfWins) : undefined);
    const rfWr = formatWinRate(recentForm.winRate, rfWins, rfLosses, true);
    metaBlocks.push(`
      <div class="stats-meta-block">
        <div class="stats-meta-label">近期状态${recentForm.roleName ? ` (${escapeHtml(recentForm.roleName)})` : ''}</div>
        <div class="stats-meta-chips">
          <span class="stats-meta-chip">胜率 <strong>${escapeHtml(rfWr)}</strong></span>
          <span class="stats-meta-chip">场均消灭 <strong>${escapeHtml((Number(recentForm.aveKill) || 0).toFixed(1))}</strong></span>
          <span class="stats-meta-chip">场均助攻 <strong>${escapeHtml((Number(recentForm.aveAssist) || 0).toFixed(1))}</strong></span>
          <span class="stats-meta-chip">场均伤害 <strong>${escapeHtml(formatNumber(recentForm.aveDamage ?? 0))}</strong></span>
          <span class="stats-meta-chip">场均治疗 <strong>${escapeHtml(formatNumber(recentForm.aveCure ?? 0))}</strong></span>
          <span class="stats-meta-chip">场均抵挡 <strong>${escapeHtml(formatNumber(recentForm.aveResistDamage ?? 0))}</strong></span>
        </div>
      </div>`);
  }
  if (frequentHeroes.length) {
    metaBlocks.push(`
      <div class="stats-meta-block">
        <div class="stats-meta-label">常用英雄</div>
        <div class="stats-meta-chips">
          ${frequentHeroes.map(h => `<span class="stats-meta-chip"><strong>${escapeHtml(h.heroName || '-')}</strong>${h.roleName ? ` · ${escapeHtml(h.roleName)}` : ''}</span>`).join('')}
        </div>
      </div>`);
  }
  if (provinceRanks.length) {
    metaBlocks.push(`
      <div class="stats-meta-block">
        <div class="stats-meta-label">地区 / 战区榜</div>
        <div class="stats-meta-chips">
          ${provinceRanks.map(r => {
            const area = [r.province, r.areaName].filter(Boolean).join('');
            const rankPart = r.rankNum ? `#${r.rankNum}` : '';
            const titlePart = r.title ? ` (${r.title})` : '';
            return `<span class="stats-meta-chip">${escapeHtml(area || '战区')} · <strong>${escapeHtml(r.heroName || '-')}</strong> ${escapeHtml(rankPart)}${escapeHtml(titlePart)}</span>`;
          }).join('')}
        </div>
      </div>`);
  }
  if (socialEntries.length) {
    metaBlocks.push(`
      <div class="stats-meta-block">
        <div class="stats-meta-label">社交 / 认可</div>
        <div class="stats-meta-chips">
          ${socialEntries.map(([k, v]) => `<span class="stats-meta-chip">${escapeHtml(k)} <strong>${escapeHtml(formatNumber(v))}</strong></span>`).join('')}
        </div>
      </div>`);
  }
  metaEl.innerHTML = `
    <div class="stats-insights-title">近期状态与高光标签</div>
    ${metaBlocks.join('') || '<div class="hint-text">暂无更多标签数据</div>'}`;
}

function renderStatsResults() {
  const p = statsState.profile;
  const overviewNoticeEl = $('statsOverviewNotice');
  if (!p) {
    if (overviewNoticeEl) {
      overviewNoticeEl.textContent = '';
      overviewNoticeEl.classList.add('hidden');
    }
    const insightsGrid = $('statsOverviewInsightsGrid');
    if (insightsGrid) insightsGrid.classList.add('hidden');
    $('statsProfileSection').classList.add('hidden');
    $('statsEmptyPlaceholder').classList.remove('hidden');
    const canBrowseSubtabs = Boolean(statsState.auth?.authorized);
    $('statsDetailsSection').classList.toggle('hidden', !canBrowseSubtabs);
    if (canBrowseSubtabs) {
      $('statsSubtabMatchCount').textContent = '0';
      $('statsSubtabHeroCount').textContent = '0';
      renderStatsMatchList();
      renderStatsHeroTable();
      setStatsSubTab(statsState.activeSubtab);
    }
    return;
  }

  if (overviewNoticeEl) {
    const noticeText = String(p.notice || '').trim();
    if (noticeText) {
      overviewNoticeEl.textContent = noticeText;
      overviewNoticeEl.classList.remove('hidden');
    } else {
      overviewNoticeEl.textContent = '';
      overviewNoticeEl.classList.add('hidden');
    }
  }

  $('statsEmptyPlaceholder').classList.add('hidden');
  $('statsProfileSection').classList.remove('hidden');
  $('statsDetailsSection').classList.remove('hidden');

  const avatarEl = $('statsPlayerAvatar');
  const fallbackEl = $('statsPlayerAvatarFallback');
  const iconUrl = safeImageUrl(p.iconUrl);
  if (iconUrl) {
    avatarEl.src = iconUrl;
    avatarEl.classList.remove('hidden');
    fallbackEl.classList.add('hidden');
    avatarEl.onerror = () => {
      avatarEl.classList.add('hidden');
      fallbackEl.classList.remove('hidden');
    };
  } else {
    avatarEl.removeAttribute('src');
    avatarEl.classList.add('hidden');
    fallbackEl.textContent = (p.battleTag || 'OW').slice(0, 2).toUpperCase();
    fallbackEl.classList.remove('hidden');
  }

  $('statsPlayerTag').textContent = p.battleTag || statsState.battleTag || '-';

  const titleEl = $('statsPlayerTitle');
  if (p.title) {
    titleEl.textContent = p.title;
    titleEl.classList.remove('hidden');
  } else {
    titleEl.classList.add('hidden');
  }

  const levelEl = $('statsPlayerLevel');
  if (p.level !== null && p.level !== undefined && p.level !== '') {
    levelEl.textContent = `Lv.${p.level}`;
    levelEl.classList.remove('hidden');
  } else {
    levelEl.classList.add('hidden');
  }

  const timeEl = $('statsPlayerGameTime');
  if (p.gameTimeText) {
    timeEl.textContent = `游戏时长 ${p.gameTimeText}`;
    timeEl.classList.remove('hidden');
  } else {
    timeEl.classList.add('hidden');
  }

  const modeLabel = statsState.gameMode === 'leisure' ? '快速游戏' : '竞技比赛';
  const seasonSel = $('statsSeasonSelect');
  const seasonLabel = seasonSel?.selectedOptions?.[0]?.textContent || (p.season ? `赛季 ${p.season}` : '当前赛季');
  $('statsModeSeasonBadge').textContent = `${modeLabel} · ${seasonLabel}`;
  $('statsCacheBadge').classList.toggle('hidden', !p.fromCache);

  const matches = statsState.matches;
  let wins = 0;
  let losses = 0;
  let draws = 0;
  for (const m of matches) {
    const cls = classifyMatchResult(m);
    if (cls === 'win') wins++;
    else if (cls === 'loss') losses++;
    else draws++;
  }
  const decided = wins + losses;
  const recentWr = decided > 0 ? `${((wins / decided) * 100).toFixed(1)}%` : '-';
  $('statsRecentSummaryStrip').innerHTML = matches.length
    ? `<span class="stats-strip-pill">已加载 ${matches.length} 场</span>
       <span class="stats-strip-pill win">${wins} 胜</span>
       <span class="stats-strip-pill loss">${losses} 负</span>
       ${draws ? `<span class="stats-strip-pill">${draws} 平</span>` : ''}
       <span class="stats-strip-pill">近期胜率 ${escapeHtml(recentWr)}</span>`
    : '<span class="hint-text">当前筛选暂无对局记录</span>';

  const isLeisure = statsState.gameMode === 'leisure';
  $('statsRoleRanksWrap').classList.toggle('is-leisure', isLeisure);
  $('statsRoleModeNote').classList.toggle('hidden', !isLeisure);

  const ranks = Array.isArray(p.roleRanks) ? p.roleRanks : [];
  $('statsRoleRanksGrid').innerHTML = CANONICAL_COMP_ROLES.map(role => {
    const r = matchCanonicalRole(ranks, role);
    const hasRank = Boolean(r && r.isRanked !== false && r.currentRank);
    const curRankText = hasRank ? r.currentRank : '未定级';
    const peakText = r?.peakRank || '-';
    const w = Number(r?.wins) || 0;
    const l = Number(r?.losses) || 0;
    const g = r?.games != null ? Number(r.games) : (w + l);
    const wrText = formatWinRate(r?.winRate, w, l);
    const kdaNum = Number(r?.kda);
    const maxStreak = Number(r?.maxWinStreak);
    const coreCnt = Number(r?.coreCount);
    return `
      <div class="stats-role-card ${role.cls}">
        <div class="stats-role-head">
          <span class="stats-role-badge">${escapeHtml(role.label)}</span>
          ${Number.isFinite(kdaNum) && kdaNum > 0 ? `<span class="stats-role-kda">KDA ${escapeHtml(kdaNum.toFixed(2))}</span>` : ''}
          <span class="stats-role-winrate">胜率 ${escapeHtml(wrText)}</span>
        </div>
        <div class="stats-role-cur ${hasRank ? '' : 'unranked'}">${escapeHtml(curRankText)}</div>
        <div class="stats-role-meta">
          <span>最高：<strong>${escapeHtml(peakText)}</strong></span>
          <span>${escapeHtml(String(g))} 场 (${escapeHtml(String(w))}W / ${escapeHtml(String(l))}L)</span>
          ${Number.isFinite(maxStreak) && maxStreak > 0 ? `<span>最高连胜 <strong>${escapeHtml(String(maxStreak))}</strong></span>` : ''}
          ${Number.isFinite(coreCnt) && coreCnt > 0 ? `<span>核心 <strong>${escapeHtml(String(coreCnt))}</strong></span>` : ''}
        </div>
      </div>`;
  }).join('');

  renderOverviewInsights(p);

  $('statsSubtabMatchCount').textContent = String(matches.length);
  $('statsSubtabHeroCount').textContent = String(statsState.heroStats.length);

  renderStatsMatchList();
  renderStatsHeroTable();
  setStatsSubTab(statsState.activeSubtab);
}

function renderTeamTableHtml(title, cls, players) {
  const list = Array.isArray(players) ? players : [];
  const rows = list.length
    ? list.map(pl => {
      const tagText = pl.battleTag || '-';
      const tokenAttr = pl.customerToken ? ` data-customer-token="${escapeHtml(pl.customerToken)}"` : '';
      const tagAttr = pl.battleTag ? ` data-battle-tag="${escapeHtml(pl.battleTag)}"` : '';
      const playerCell = (pl.customerToken || pl.battleTag)
        ? `<button type="button" class="stats-player-link"${tokenAttr}${tagAttr} title="点击查询该玩家战绩">${escapeHtml(tagText)}</button>${pl.isSelf ? ' <span class="hint-text">(我)</span>' : ''}`
        : `${escapeHtml(tagText)}${pl.isSelf ? ' (我)' : ''}`;
      const partyNum = Number(pl.partyGroup) || 0;
      const partyBadge = partyNum > 0
        ? `<span class="stats-party-badge party-${Math.min(4, partyNum)}">开黑#${escapeHtml(String(partyNum))}</span>`
        : '';
      const heroRole = pl.roleName ? `${pl.heroName || '-'} · ${pl.roleName}` : (pl.heroName || '-');
      const heroIcon = safeImageUrl(pl.heroIcon);
      const perks = Array.isArray(pl.perks) ? pl.perks : [];
      const perksHtml = perks.length
        ? `<div class="stats-perk-list">${perks.map(pk => `<span class="stats-perk-chip">Lv.${escapeHtml(String(pk.level ?? ''))} ${escapeHtml(pk.name || pk.guid || '')}</span>`).join('')}</div>`
        : '';
      return `
        <tr class="${pl.isSelf ? 'stats-self-row' : ''}">
          <td>${playerCell}${partyBadge}</td>
          <td>
            <div class="stats-detail-hero-cell">
              <div class="stats-detail-hero-main">
                ${heroIcon ? `<img class="stats-detail-hero-icon" src="${escapeHtml(heroIcon)}" alt="${escapeHtml(pl.heroName || '')}" onerror="this.style.display='none'" />` : ''}
                <span>${escapeHtml(heroRole)}</span>
              </div>
              ${perksHtml}
            </div>
          </td>
          <td>${renderRankBadge(pl.rankText, pl.isRanked)}</td>
          <td>${escapeHtml(String(pl.kills ?? 0))} / ${escapeHtml(String(pl.assists ?? 0))} / ${escapeHtml(String(pl.deaths ?? 0))}</td>
          <td>${escapeHtml(formatNumber(pl.finalHits ?? 0))}</td>
          <td>${escapeHtml(formatNumber(pl.heroDamage ?? 0))}</td>
          <td>${escapeHtml(formatNumber(pl.healing ?? 0))}</td>
          <td>${escapeHtml(formatNumber(pl.resistDamage ?? 0))}</td>
          <td>${escapeHtml(formatNumber(pl.damageTaken ?? 0))}</td>
          <td>${escapeHtml(formatObjectiveSec(pl.objectiveTimeSec ?? 0))}</td>
        </tr>`;
    }).join('')
    : '<tr><td colspan="10" class="hint-text">暂无阵容明细</td></tr>';
  return `
    <div class="stats-team-box">
      <div class="stats-team-title ${cls}">${escapeHtml(title)}</div>
      <div class="stats-table-scroll">
        <table class="stats-detail-table">
          <thead>
            <tr>
              <th>玩家</th><th>英雄 / 职责</th><th>段位</th><th>消灭/助攻/死亡</th><th>最后一击</th><th>输出伤害</th><th>治疗量</th><th>伤害抵挡</th><th>承受伤害</th><th>目标点时间</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
}

function renderMatchDetailPanel(m) {
  const id = String(m.matchId);
  const mode = m.gameMode || statsState.gameMode;
  const cacheKey = `${statsState.customerToken || 'self'}|${id}|${mode}`;
  if (statsState.loadingDetailIds.has(id)) {
    return '<div class="stats-match-detail"><div class="hint-text">正在加载 10 人对局详情...</div></div>';
  }
  const err = statsState.detailErrors.get(id);
  if (err) {
    return `<div class="stats-match-detail"><div class="result-box err">详情加载失败：${escapeHtml(err)}</div></div>`;
  }
  const d = statsState.matchDetailCache.get(cacheKey);
  if (!d) {
    return '<div class="stats-match-detail"><div class="hint-text">暂无详情数据</div></div>';
  }
  const hasScore = d.teamScore !== null && d.teamScore !== undefined && d.opponentScore !== null && d.opponentScore !== undefined;
  const modeDisplay = d.gameModeZh || d.gameMode || mode;
  const durText = Number(d.durationSec) > 0 ? ` · 时长：${escapeHtml(formatDurationSec(d.durationSec))}` : '';
  const teamBans = Array.isArray(d.teamBanHeroes) ? d.teamBanHeroes.filter(Boolean) : [];
  const enemyBans = Array.isArray(d.enemyBanHeroes) ? d.enemyBanHeroes.filter(Boolean) : [];
  const swaps = Array.isArray(d.selfHeroSwaps) ? d.selfHeroSwaps : [];
  const banSwapHtml = (teamBans.length || enemyBans.length || swaps.length)
    ? `<div class="stats-ban-swap-bar">
        ${teamBans.length ? `<div class="stats-ban-group"><span class="stats-ban-label">我方禁用：</span>${teamBans.map(h => `<span class="stats-meta-chip">${escapeHtml(h)}</span>`).join('')}</div>` : ''}
        ${enemyBans.length ? `<div class="stats-ban-group"><span class="stats-ban-label">敌方禁用：</span>${enemyBans.map(h => `<span class="stats-meta-chip">${escapeHtml(h)}</span>`).join('')}</div>` : ''}
        ${swaps.length ? `<div class="stats-ban-group"><span class="stats-ban-label">英雄切换：</span>${swaps.map(sw => {
          const rateNum = Number(sw.useTimeRate ?? sw.rate ?? 0) || 0;
          return `<span class="stats-meta-chip"><strong>${escapeHtml(sw.heroName || '-')}</strong> ${escapeHtml(rateNum.toFixed(0))}% (${escapeHtml(formatDurationSec(sw.useTimeSec))})</span>`;
        }).join('')}</div>` : ''}
      </div>`
    : '';
  return `
    <div class="stats-match-detail">
      <div class="stats-detail-head">
        <div class="stats-detail-head-left">
          ${d.rankRangeText ? `<span class="stats-rank-range-pill">对局段位：${escapeHtml(d.rankRangeText)}</span>` : ''}
          <span>地图：<strong>${escapeHtml(d.mapName || m.mapName || '-')}</strong> · 模式：${escapeHtml(modeDisplay)} · 结果：${escapeHtml(d.resultText || m.resultText || '-')}${hasScore ? ` (${escapeHtml(String(d.teamScore))} : ${escapeHtml(String(d.opponentScore))})` : ''} · 开始：${escapeHtml(formatMatchTime(d.beginTs ?? m.beginTs))}${durText}</span>
        </div>
        ${d.fromCache ? '<span class="web-tool-badge">本地缓存</span>' : ''}
      </div>
      ${banSwapHtml}
      <div class="stats-teams-stack">
        ${renderTeamTableHtml('友方队伍 (Allies)', 'ally', d.allies)}
        ${renderTeamTableHtml('敌方队伍 (Enemies)', 'enemy', d.enemies)}
      </div>
    </div>`;
}

function renderStatsMatchList() {
  const listEl = $('statsMatchList');
  const matches = statsState.matches;
  $('statsMatchCountHint').textContent = `当前已加载 ${matches.length} 场（第 ${statsState.page} 页）`;
  $('statsLoadMoreWrap').classList.toggle('hidden', !statsState.hasMore);

  const filterCountEl = $('statsMatchFilterCount');

  if (!matches.length) {
    if (filterCountEl) filterCountEl.textContent = '';
    if (!statsState.profile) {
      $('statsMatchCountHint').textContent = '尚未查询玩家对局';
      listEl.innerHTML = `
        <div class="stats-empty-inline">
          <div class="stats-empty-inline-title">尚未查询玩家战绩</div>
          <div class="stats-empty-inline-desc">请在上方输入 BattleTag、点击「查询当前登录账号」或点击好友卡片查看最近对局；也可直接切换「战报与拍档」「英雄榜与省榜」。</div>
        </div>`;
      return;
    }
    const isLeisure = statsState.gameMode === 'leisure';
    const nextMode = isLeisure ? 'sport' : 'leisure';
    const nextLabel = isLeisure ? '切换到竞技比赛' : '切换到快速游戏';
    listEl.innerHTML = `
      <div class="stats-empty-inline">
        <div class="stats-empty-inline-title">当前模式或当前赛季暂未拉取到对局记录。</div>
        <div class="stats-empty-inline-desc">可尝试切换其他赛季，或点击「国服好友战绩」中的好友卡片直接查询。</div>
        <button type="button" class="btn btn-sm btn-accent" id="btnStatsSwitchEmptyMode" data-next-mode="${escapeHtml(nextMode)}">${escapeHtml(nextLabel)}</button>
      </div>`;
    const switchEmptyBtn = $('btnStatsSwitchEmptyMode');
    if (switchEmptyBtn) {
      switchEmptyBtn.onclick = () => {
        const targetMode = switchEmptyBtn.dataset.nextMode === 'leisure' ? 'leisure' : 'sport';
        const wasSelf = Boolean(statsState.lastSelfMode);
        const prevToken = statsState.customerToken || '';
        const prevTag = statsState.battleTag || '';
        setStatsGameMode(targetMode);
        resetStatsQueryData(true);
        if (statsState.auth?.authorized) {
          statsState.friendsLoaded = false;
          if (!statsState.friendsCollapsed) {
            loadStatsFriends(false);
          }
        }
        if (wasSelf && !prevTag) {
          queryPlayerStats(1, { append: false, selfOverride: true, customerTokenOverride: '', battleTagOverride: '' });
        } else if (prevTag || prevToken) {
          queryPlayerStats(1, {
            append: false,
            selfOverride: wasSelf,
            customerTokenOverride: prevToken || null,
            battleTagOverride: prevTag || null
          });
        } else {
          renderStatsResults();
        }
      };
    }
    return;
  }

  const resFilter = statsState.matchResultFilter || 'all';
  const roleFilter = String(statsState.matchRoleFilter || '').trim();
  const heroQuery = String(statsState.matchHeroQuery || '').trim().toLowerCase();
  const roleAliases = {
    '重装': ['重装', '坦克', 'tank'],
    '输出': ['输出', '伤害', 'damage', 'dps'],
    '支援': ['支援', '辅助', 'support']
  };
  const filtered = matches.filter(m => {
    if (resFilter !== 'all' && classifyMatchResult(m) !== resFilter) return false;
    if (roleFilter) {
      const rName = String(m.roleName || '').toLowerCase();
      const targets = roleAliases[roleFilter] || [roleFilter.toLowerCase()];
      if (!targets.some(t => rName.includes(t))) return false;
    }
    if (heroQuery && !String(m.heroName || '').toLowerCase().includes(heroQuery)) return false;
    return true;
  });

  if (filterCountEl) filterCountEl.textContent = `显示 ${filtered.length} / ${matches.length} 场`;

  if (!filtered.length) {
    listEl.innerHTML = '<div class="hint-text" style="padding:16px 0;">没有符合当前筛选条件的对局记录。</div>';
    return;
  }

  listEl.innerHTML = filtered.map(m => {
    const id = String(m.matchId);
    const expanded = statsState.expandedMatchIds.has(id);
    const resCls = classifyMatchResult(m);
    const heroIcon = safeImageUrl(m.heroIcon);
    const hasScore = m.teamScore !== null && m.teamScore !== undefined && m.opponentScore !== null && m.opponentScore !== undefined;
    const scoreHtml = hasScore
      ? `<div class="stats-score-pill">${escapeHtml(String(m.teamScore))} : ${escapeHtml(String(m.opponentScore))}</div>`
      : `<div class="stats-score-pill">-</div>`;
    const rankBadgeHtml = m.rankText && String(m.rankText).trim()
      ? renderRankBadge(String(m.rankText).trim(), true)
      : '';
    const mvpBadges = [
      m.killMax ? '<span class="stats-mvp-badge">最高消灭</span>' : '',
      m.heroDamageMax ? '<span class="stats-mvp-badge">最高伤害</span>' : '',
      m.cureMax ? '<span class="stats-mvp-badge">最高治疗</span>' : '',
      m.resistDamageMax ? '<span class="stats-mvp-badge">最高抵挡</span>' : ''
    ].filter(Boolean).join('');
    const mapText = [m.mapName || '未知地图', m.mapModeZh].filter(Boolean).join(' · ');
    const modeText = [m.gameModeZh || m.gameMode || statsState.gameMode, m.instanceTypeZh].filter(Boolean).join(' · ');
    const rel = formatRelativeTime(m.beginTs);
    const timeStr = formatMatchTime(m.beginTs);
    return `
      <div class="stats-match-item ${expanded ? 'expanded' : ''}" data-match-id="${escapeHtml(id)}">
        <div class="stats-match-row">
          <div class="stats-res-badge ${resCls}">${escapeHtml(m.resultText || '-')}</div>
          <div class="stats-match-hero">
            ${heroIcon ? `<img class="stats-hero-icon" src="${escapeHtml(heroIcon)}" alt="${escapeHtml(m.heroName || '')}" onerror="this.style.display='none'" />` : ''}
            <div class="stats-hero-text">
              <div class="stats-hero-name">
                <span>${escapeHtml(m.heroName || '未知英雄')}</span>
                ${m.roleName ? `<span class="tag-pill">${escapeHtml(m.roleName)}</span>` : ''}
                ${rankBadgeHtml}
                ${mvpBadges}
              </div>
              <div class="stats-map-sub">${escapeHtml(mapText)} · ${escapeHtml(modeText)}</div>
            </div>
          </div>
          ${scoreHtml}
          <div>
            <div class="stats-match-kda">${escapeHtml(String(m.kills ?? 0))} / ${escapeHtml(String(m.deaths ?? 0))} / ${escapeHtml(String(m.assists ?? 0))}</div>
            <div class="stats-match-sub">K/D/A · 终结 ${escapeHtml(String(m.finalHits ?? 0))}</div>
          </div>
          <div class="stats-match-metrics">
            <span>伤害 <strong>${escapeHtml(formatNumber(m.heroDamage))}</strong></span>
            <span>治疗 <strong>${escapeHtml(formatNumber(m.healing))}</strong></span>
            <span>抵挡 <strong>${escapeHtml(formatNumber(m.resistDamage ?? 0))}</strong></span>
            <span>承伤 <strong>${escapeHtml(formatNumber(m.damageTaken ?? 0))}</strong></span>
          </div>
          <div>
            <div class="stats-match-kda">${escapeHtml(rel || timeStr)}</div>
            <div class="stats-match-sub">${rel ? `${escapeHtml(timeStr)} · ` : ''}${escapeHtml(formatDurationSec(m.durationSec))}</div>
          </div>
          <div class="stats-match-chevron">${expanded ? '▲' : '▼'}</div>
        </div>
        ${expanded ? renderMatchDetailPanel(m) : ''}
      </div>`;
  }).join('');

  listEl.querySelectorAll('.stats-match-row').forEach(row => {
    row.onclick = () => {
      const id = row.parentElement?.dataset.matchId;
      if (id) toggleMatchDetail(id);
    };
  });

  listEl.querySelectorAll('.stats-player-link').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      queryPlayerByCustomerToken(btn.dataset.customerToken || '', btn.dataset.battleTag || '');
    };
  });
}

function resolveHeroMetricField(key) {
  const mode = statsState.heroMetricMode || 'ave';
  if (mode === 'total') return key;
  const prefix = mode === 'per10' ? 'per10' : 'ave';
  return `${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

function getHeroSortValue(h, key) {
  if (key === 'winRate') return normalizeWinRateNum(h.winRate, h.wins, Number(h.games || 0) - Number(h.wins || 0)) ?? -1;
  if (key === 'games' || key === 'playTimeSec') return Number(h[key]) || 0;
  const field = resolveHeroMetricField(key);
  return Number(h[field] ?? h[key]) || 0;
}

function renderStatsHeroTable() {
  const wrap = $('statsHeroTableWrap');
  const rawList = Array.isArray(statsState.heroStats) ? [...statsState.heroStats] : [];
  const qFilter = statsState.heroQueueFilter || 'all';
  let list = [];
  if (qFilter === 'all') {
    const allRows = rawList.filter(h => String(h.queueType || '').toLowerCase() === 'all');
    if (allRows.length) {
      list = allRows;
    } else {
      const byHero = new Map();
      for (const h of rawList) {
        const name = String(h.heroName || '').trim();
        const prev = byHero.get(name);
        if (!prev || (Number(h.playTimeSec) || 0) > (Number(prev.playTimeSec) || 0) || ((Number(h.playTimeSec) || 0) === (Number(prev.playTimeSec) || 0) && (Number(h.games) || 0) > (Number(prev.games) || 0))) {
          byHero.set(name, h);
        }
      }
      list = [...byHero.values()];
    }
  } else {
    list = rawList.filter(h => String(h.queueType || '').toLowerCase() === qFilter);
  }

  if (!list.length) {
    if (!statsState.profile) {
      wrap.innerHTML = '<div class="hint-text" style="padding:18px;">尚未查询玩家战绩。输入 BattleTag 或点击好友卡片查询后，此处将展示赛季英雄数据。</div>';
      return;
    }
    wrap.innerHTML = '<div class="hint-text" style="padding:18px;">当前队列或赛季暂无赛季英雄统计数据。</div>';
    return;
  }

  const sortKey = statsState.heroSortKey;
  const dir = statsState.heroSortDir === 'asc' ? 1 : -1;
  list.sort((a, b) => (getHeroSortValue(a, sortKey) - getHeroSortValue(b, sortKey)) * dir);

  const metricMode = statsState.heroMetricMode || 'ave';
  const metricPrefix = metricMode === 'per10' ? '10分' : (metricMode === 'total' ? '累计' : '场均');
  const fmtVal = (val, isInt) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return '0';
    return (metricMode === 'total' || isInt) ? formatNumber(n) : n.toFixed(1);
  };
  const showQueuePill = qFilter === 'all' && new Set(list.map(h => h.queueType).filter(Boolean)).size > 1;
  const queueLabels = { preset: '预设', open: '开放', v6: '6v6', all: '全部' };

  const th = (key, label) => {
    const active = sortKey === key;
    const arrow = active ? (statsState.heroSortDir === 'asc' ? ' ▲' : ' ▼') : '';
    return `<th class="sortable-th ${active ? 'active-sort' : ''}" data-sort-key="${escapeHtml(key)}">${escapeHtml(label)}${arrow}</th>`;
  };

  wrap.innerHTML = `
    <table class="stats-hero-table">
      <thead>
        <tr>
          <th>英雄</th>
          <th>职责</th>
          ${th('games', '场次')}
          ${th('winRate', '胜率')}
          ${th('playTimeSec', '时长')}
          ${th('kills', `${metricPrefix}消灭`)}
          ${th('deaths', `${metricPrefix}死亡`)}
          ${th('assists', `${metricPrefix}助攻`)}
          ${th('heroDamage', `${metricPrefix}伤害`)}
          ${th('healing', `${metricPrefix}治疗`)}
          ${th('resistDamage', `${metricPrefix}抵挡`)}
        </tr>
      </thead>
      <tbody>
        ${list.map(h => {
          const icon = safeImageUrl(h.iconUrl);
          const games = Number(h.games) || 0;
          const wins = Number(h.wins) || 0;
          const wrNum = normalizeWinRateNum(h.winRate, wins, Math.max(0, games - wins));
          const wrPct = wrNum !== null ? Math.max(0, Math.min(100, wrNum)) : 0;
          const wrLabel = wrNum !== null ? `${wrNum.toFixed(1)}%` : '-';
          const qType = String(h.queueType || '').toLowerCase();
          return `
            <tr>
              <td>
                <div class="hero-cell">
                  ${icon ? `<img class="hero-cell-icon" src="${escapeHtml(icon)}" alt="${escapeHtml(h.heroName || '')}" onerror="this.style.display='none'" />` : ''}
                  <strong>${escapeHtml(h.heroName || '-')}</strong>
                  ${Number(h.heroLevel) > 0 ? `<span class="tag-pill season">Lv.${escapeHtml(String(h.heroLevel))}</span>` : ''}
                  ${h.heroRankText ? renderRankBadge(h.heroRankText, true) : ''}
                  ${showQueuePill && qType && queueLabels[qType] ? `<span class="tag-pill">${escapeHtml(queueLabels[qType])}</span>` : ''}
                </div>
              </td>
              <td>${h.roleName ? `<span class="tag-pill">${escapeHtml(h.roleName)}</span>` : '-'}</td>
              <td>${escapeHtml(formatNumber(games))}</td>
              <td>
                <div class="wr-cell">
                  <span><strong>${escapeHtml(wrLabel)}</strong> <span class="hint-text">(${escapeHtml(String(wins))}胜)</span></span>
                  <div class="wr-bar-track"><div class="wr-bar-fill" style="width:${wrPct.toFixed(1)}%"></div></div>
                </div>
              </td>
              <td>${escapeHtml(formatPlayTimeHoursMin(h.playTimeSec))}</td>
              <td>${escapeHtml(fmtVal(h[resolveHeroMetricField('kills')] ?? h.kills, false))}</td>
              <td>${escapeHtml(fmtVal(h[resolveHeroMetricField('deaths')] ?? h.deaths, false))}</td>
              <td>${escapeHtml(fmtVal(h[resolveHeroMetricField('assists')] ?? h.assists, false))}</td>
              <td>${escapeHtml(formatNumber(h[resolveHeroMetricField('heroDamage')] ?? h.heroDamage))}</td>
              <td>${escapeHtml(formatNumber(h[resolveHeroMetricField('healing')] ?? h.healing))}</td>
              <td>${escapeHtml(formatNumber(h[resolveHeroMetricField('resistDamage')] ?? h.resistDamage))}</td>
            </tr>`;
        }).join('')}
      </tbody>
    </table>`;

  wrap.querySelectorAll('.sortable-th').forEach(col => {
    col.onclick = () => {
      const k = col.dataset.sortKey;
      if (!k) return;
      if (statsState.heroSortKey === k) {
        statsState.heroSortDir = statsState.heroSortDir === 'desc' ? 'asc' : 'desc';
      } else {
        statsState.heroSortKey = k;
        statsState.heroSortDir = 'desc';
      }
      renderStatsHeroTable();
    };
  });
}

async function toggleMatchDetail(matchId) {
  const id = String(matchId);
  if (statsState.expandedMatchIds.has(id)) {
    statsState.expandedMatchIds.delete(id);
    renderStatsMatchList();
    return;
  }

  statsState.expandedMatchIds.add(id);
  const m = statsState.matches.find(x => String(x.matchId) === id);
  const mode = m?.gameMode || statsState.gameMode;
  const cacheKey = `${statsState.customerToken || 'self'}|${id}|${mode}`;

  if (statsState.matchDetailCache.has(cacheKey) || statsState.loadingDetailIds.has(id)) {
    renderStatsMatchList();
    return;
  }

  const epoch = statsState.queryEpoch;
  statsState.detailErrors.delete(id);
  statsState.loadingDetailIds.add(id);
  renderStatsMatchList();

  try {
    const qs = new URLSearchParams({
      customerToken: statsState.customerToken || '',
      matchId: id,
      gameMode: mode
    });
    const detail = await dashenApi(`/api/dashen/match-detail?${qs.toString()}`);
    if (epoch !== statsState.queryEpoch) return;
    statsState.matchDetailCache.set(cacheKey, detail);
  } catch (err) {
    if (epoch !== statsState.queryEpoch) return;
    handleStatsRateLimitError(err);
    statsState.detailErrors.set(id, err.message);
  } finally {
    if (epoch === statsState.queryEpoch) {
      statsState.loadingDetailIds.delete(id);
      renderStatsMatchList();
    }
  }
}

function resetStatsAccount(battleTag = '') {
  stopStatsAutoRefresh(true);
  stopStatsCooldownTimer();
  statsState.authReqSeq++;
  statsState.playerReqSeq++;
  statsState.friendsReqSeq++;
  statsState.reportReqSeq++;
  statsState.billboardReqSeq++;
  statsState.provinceReqSeq++;
  statsState.auth = { authorized: false };
  statsState.loadingPlayer = false;
  statsState.loadingFriends = false;
  statsState.loadingReport = false;
  statsState.loadingBillboard = false;
  statsState.loadingProvince = false;
  statsState.friendsSearch = '';
  resetStatsQueryData(true);

  for (const id of ['btnStatsQuery', 'btnStatsQuerySelf', 'btnStatsLoadMore', 'btnStatsRefreshNow',
    'btnStatsLoadFriends', 'btnStatsLoadReport', 'btnStatsLoadBillboard', 'btnStatsLoadProvince']) {
    $(id).disabled = false;
  }
  for (const id of ['statsFriendsStatus', 'statsReportStatus', 'statsHeroBillboardStatus',
    'statsProvinceRankStatus', 'statsFooterStatus', 'statsReportBody', 'statsHeroBillboardList',
    'statsProvinceRankList', 'statsMatchList', 'statsHeroTableWrap']) {
    $(id).replaceChildren();
  }
  $('statsFriendsSearch').value = '';
  $('statsBattleTagInput').value = battleTag;
  $('statsManRoleId').value = '';
  $('statsManBattleTag').value = '';
  $('statsManToken').value = '';
  $('statsQueryNotice').classList.add('hidden');
  renderStatsAuthUi();
}

async function loginDashenWebView() {
  const btn = $('btnStatsWebLogin');
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '等待扫码登录...';
  try {
    const res = await dashenApi('/api/dashen/auth-webview', { method: 'POST', body: '{}' });
    if (res?.authorized) {
      resetStatsAccount();
    }
    showToast(res.message || (res.authorized ? '网易大神扫码授权成功' : '未完成扫码授权'));
    await refreshStatsAuthStatus();
  } catch (err) {
    handleStatsRateLimitError(err);
    showToast(`扫码授权失败：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

async function saveDashenManual() {
  const roleId = $('statsManRoleId').value.trim();
  const token = $('statsManToken').value.trim();
  const rawDts = Number($('statsManDts').value.trim());
  const rawServer = Number($('statsManServer').value.trim());
  const dts = Number.isInteger(rawDts) && rawDts > 0 ? rawDts : 2026;
  const server = Number.isInteger(rawServer) && rawServer > 0 ? rawServer : 1;
  const savedBattleTag = $('statsManBattleTag').value.trim();
  if (!roleId || !token) {
    showToast('请填写 RoleId 和 Token');
    return;
  }
  const btn = $('btnStatsSaveManual');
  btn.disabled = true;
  try {
    await dashenApi('/api/dashen/auth-manual', {
      method: 'POST',
      body: JSON.stringify({ roleId, token, dts, server, savedBattleTag })
    });
    $('statsManToken').value = '';
    $('statsManualBox').classList.add('hidden');
    resetStatsAccount(savedBattleTag);
    showToast('手动凭证已加密保存');
    await refreshStatsAuthStatus();
  } catch (err) {
    showToast(`保存凭证失败：${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function clearDashenCache() {
  const btn = $('btnStatsClearCache');
  if (btn) btn.disabled = true;
  try {
    const res = await dashenApi('/api/dashen/cache-clear', { method: 'POST', body: '{}' });
    statsState.queryEpoch++;
    statsState.expandedMatchIds.clear();
    statsState.matchDetailCache.clear();
    statsState.loadingDetailIds.clear();
    statsState.detailErrors.clear();
    statsState.reportData = null;
    statsState.reportLoaded = false;
    statsState.billboardData = null;
    statsState.billboardLoaded = false;
    statsState.billboardToken = '';
    statsState.provinceData = null;
    statsState.provinceLoaded = false;
    statsState.friends = [];
    statsState.friendsAwards = [];
    statsState.friendsLoaded = false;
    if ($('statsFriendsStatus')) $('statsFriendsStatus').textContent = '';

    const memCnt = Number(res?.memoryCleared ?? 0);
    const diskCnt = Number(res?.diskCleared ?? 0);
    const msg = `已清空战绩缓存（内存 ${memCnt} 条 / 磁盘 ${diskCnt} 个）`;
    if ($('statsFooterStatus')) $('statsFooterStatus').textContent = msg;
    showToast(msg);

    if (statsState.auth?.authorized) {
      if (!statsState.friendsCollapsed) {
        loadStatsFriends(true);
      } else {
        renderStatsFriends();
      }
      if (statsState.activeSubtab === 'report') {
        loadDashenShareReport(true);
      } else if (statsState.activeSubtab === 'billboard') {
        loadDashenHeroBillboard(true);
        loadDashenProvinceRank(true);
      } else {
        renderStatsMatchList();
      }
    } else {
      renderStatsFriends();
      renderStatsMatchList();
    }
  } catch (err) {
    handleStatsRateLimitError(err);
    const msg = `清空战绩缓存失败：${err.message}`;
    if ($('statsFooterStatus')) $('statsFooterStatus').textContent = msg;
    showToast(msg);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function buildDailyWinLossSvg(dailyList) {
  const list = Array.isArray(dailyList) ? dailyList : [];
  if (!list.length) {
    return '<div class="hint-text">暂无每日胜负走势数据</div>';
  }
  const n = list.length;
  const vbWidth = Math.max(460, n * 56 + 44);
  const vbHeight = 190;
  const padLeft = 26;
  const padRight = 18;
  const padTop = 26;
  const padBottom = 34;
  const plotW = vbWidth - padLeft - padRight;
  const plotH = vbHeight - padTop - padBottom;
  const maxGames = Math.max(1, ...list.map(d => {
    const w = Math.max(0, Number(d.wins ?? d.winCount ?? 0) || 0);
    const l = Math.max(0, Number(d.losses ?? d.lossCount ?? d.loseCount ?? 0) || 0);
    const dDraws = Math.max(0, Number(d.draws ?? d.drawCount ?? 0) || 0);
    const tot = Math.max(w + l + dDraws, Number(d.total ?? d.games ?? d.totalGames ?? (w + l + dDraws)) || 0);
    return tot;
  }));
  const slotW = plotW / n;
  const barW = Math.min(34, Math.max(14, slotW * 0.56));

  const gridLines = [0.25, 0.5, 0.75, 1].map(r => {
    const y = (padTop + plotH * (1 - r)).toFixed(1);
    return `<line x1="${padLeft}" y1="${y}" x2="${vbWidth - padRight}" y2="${y}" stroke="#223047" stroke-width="1" stroke-dasharray="3 3" />`;
  }).join('');

  const bars = list.map((d, i) => {
    const label = String(d.date || d.day || d.dateText || d.label || `#${i + 1}`);
    const shortLabel = label.length > 5 && /^\d{4}[-/]\d{2}[-/]\d{2}$/.test(label) ? label.slice(5) : label;
    const w = Math.max(0, Number(d.wins ?? d.winCount ?? 0) || 0);
    const l = Math.max(0, Number(d.losses ?? d.lossCount ?? d.loseCount ?? 0) || 0);
    const dDraws = Math.max(0, Number(d.draws ?? d.drawCount ?? 0) || 0);
    const tot = Math.max(w + l + dDraws, Number(d.total ?? d.games ?? d.totalGames ?? (w + l + dDraws)) || 0);
    const draws = Math.max(dDraws, tot - w - l);
    const cx = padLeft + slotW * (i + 0.5);
    const x = cx - barW / 2;

    const wH = (w / maxGames) * plotH;
    const lH = (l / maxGames) * plotH;
    const dH = (draws / maxGames) * plotH;

    const baseY = padTop + plotH;
    const wY = baseY - wH;
    const lY = wY - lH;
    const dY = lY - dH;
    const topY = dY;

    const wrText = formatWinRate(d.winRate, w, l);
    const tip = `${label}: ${tot}场 (${w}胜 ${l}负${draws > 0 ? ` ${draws}平` : ''}, 胜率 ${wrText})`;
    const barLabel = draws > 0 ? `${w}W/${l}L/${draws}D` : `${w}W/${l}L`;

    return `
      <g>
        <title>${escapeHtml(tip)}</title>
        ${w > 0 ? `<rect x="${x.toFixed(1)}" y="${wY.toFixed(1)}" width="${barW.toFixed(1)}" height="${wH.toFixed(1)}" rx="2" fill="#22c55e" fill-opacity="0.88" />` : ''}
        ${l > 0 ? `<rect x="${x.toFixed(1)}" y="${lY.toFixed(1)}" width="${barW.toFixed(1)}" height="${lH.toFixed(1)}" rx="2" fill="#ef4444" fill-opacity="0.88" />` : ''}
        ${draws > 0 ? `<rect x="${x.toFixed(1)}" y="${dY.toFixed(1)}" width="${barW.toFixed(1)}" height="${dH.toFixed(1)}" rx="2" fill="#64748b" fill-opacity="0.8" />` : ''}
        <text x="${cx.toFixed(1)}" y="${Math.max(13, topY - 6).toFixed(1)}" text-anchor="middle" fill="#cbd5e1" font-size="10" font-weight="600">${escapeHtml(barLabel)}</text>
        <text x="${cx.toFixed(1)}" y="${(baseY + 18).toFixed(1)}" text-anchor="middle" fill="#8ea0bc" font-size="10">${escapeHtml(shortLabel)}</text>
      </g>`;
  }).join('');

  return `
    <div class="stats-daily-svg-wrap">
      <svg class="stats-daily-svg" style="min-width:${vbWidth}px;" viewBox="0 0 ${vbWidth} ${vbHeight}" role="img" aria-label="每日胜负堆叠柱状图">
        ${gridLines}
        <line x1="${padLeft}" y1="${padTop + plotH}" x2="${vbWidth - padRight}" y2="${padTop + plotH}" stroke="#2c3a54" stroke-width="1" />
        ${bars}
      </svg>
    </div>`;
}

function renderPartnerCardList(list, cls, emptyText) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length) {
    return `<div class="hint-text">${escapeHtml(emptyText)}</div>`;
  }
  return `
    <div class="stats-partner-list">
      ${items.map(pt => {
        const tag = String(pt.battleTag || pt.name || '-').trim();
        const tok = String(pt.customerToken || '').trim();
        const icon = safeImageUrl(pt.iconUrl || pt.avatarUrl);
        const w = Number(pt.wins ?? pt.winCount ?? 0) || 0;
        const l = Number(pt.losses ?? pt.lossCount ?? 0) || 0;
        const g = pt.games != null ? Number(pt.games) : (pt.matchCount != null ? Number(pt.matchCount) : (w + l));
        const wr = formatWinRate(pt.winRate, w, l);
        const initials = tag.slice(0, 2).toUpperCase();
        const clickable = Boolean(tok || (tag && tag !== '-'));
        return `
          <button type="button" class="stats-partner-card ${cls}" data-customer-token="${escapeHtml(tok)}" data-battle-tag="${escapeHtml(tag)}" ${clickable ? '' : 'disabled'} title="${clickable ? `点击查询 ${escapeHtml(tag)} 战绩` : ''}">
            <div class="stats-friend-avatar-wrap">
              ${icon ? `<img class="stats-friend-avatar" src="${escapeHtml(icon)}" alt="${escapeHtml(tag)}" onerror="this.classList.add('hidden');this.nextElementSibling?.classList.remove('hidden');" />` : ''}
              <div class="stats-friend-avatar-fallback ${icon ? 'hidden' : ''}">${escapeHtml(initials)}</div>
            </div>
            <div class="stats-partner-main">
              <div class="stats-partner-tag">${escapeHtml(tag)}</div>
              <div class="stats-partner-meta">
                <span>同队 ${escapeHtml(String(Number.isFinite(g) ? g : 0))} 场</span>
                <span>${escapeHtml(String(w))}胜 ${escapeHtml(String(l))}负</span>
                ${pt.roleName ? `<span>${escapeHtml(pt.roleName)}</span>` : ''}
              </div>
            </div>
            <div class="stats-partner-wr">${escapeHtml(wr)}</div>
          </button>`;
      }).join('')}
    </div>`;
}

function renderStatsShareReport() {
  const body = $('statsReportBody');
  const statusEl = $('statsReportStatus');
  if (!body) return;

  if (!statsState.auth?.authorized) {
    if (statusEl) statusEl.textContent = '';
    body.innerHTML = '<div class="hint-text" style="padding:14px 0;">请先完成网易大神扫码登录或手动填入凭证后查看个人战报与拍档数据。</div>';
    return;
  }

  if (statsState.loadingReport && !statsState.reportData) {
    body.innerHTML = '<div class="hint-text" style="padding:14px 0;">正在加载战报与拍档数据...</div>';
    return;
  }

  const r = statsState.reportData;
  if (!r) {
    body.innerHTML = '<div class="hint-text" style="padding:14px 0;">点击“刷新战报”加载近7天或今日战报统计。</div>';
    return;
  }

  const totalGames = Number(r.totalGames ?? 0) || 0;
  const wins = Number(r.wins ?? 0) || 0;
  const losses = Number(r.losses ?? Math.max(0, totalGames - wins)) || 0;
  const wrText = formatWinRate(r.winRate, wins, losses, true);
  const fmtAvg = (val) => {
    const n = Number(val);
    return Number.isFinite(n) ? n.toFixed(1) : '0.0';
  };
  const noticeText = String(r.notice || '').trim();
  const dateRangeText = String(r.dateRange || '').trim();

  const top3 = Array.isArray(r.heroTop3) ? r.heroTop3 : [];
  const top3Html = top3.length
    ? `<div class="stats-top3-grid">
        ${top3.map((h, idx) => {
          const icon = safeImageUrl(h.heroIcon || h.iconUrl);
          const hGames = Number(h.games ?? 0) || 0;
          const hWins = Number(h.wins ?? 0) || 0;
          const hWr = formatWinRate(h.winRate, hWins, Math.max(0, hGames - hWins));
          return `
            <div class="stats-top3-card">
              <div class="stats-top3-head">
                <span class="stats-top3-rank">#${idx + 1}</span>
                ${icon ? `<img class="stats-top3-icon" src="${escapeHtml(icon)}" alt="${escapeHtml(h.heroName || '')}" onerror="this.style.display='none'" />` : ''}
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13px;">${escapeHtml(h.heroName || '-')} ${h.roleName ? `<span class="tag-pill">${escapeHtml(h.roleName)}</span>` : ''}</div>
                  <div class="hint-text">${escapeHtml(String(hGames))} 场 · ${escapeHtml(String(hWins))} 胜 · 胜率 ${escapeHtml(hWr)}</div>
                </div>
              </div>
              <div class="stats-top3-metrics">
                <span>场均消灭 <strong>${escapeHtml(fmtAvg(h.aveKills))}</strong></span>
                <span>场均死亡 <strong>${escapeHtml(fmtAvg(h.aveDeaths))}</strong></span>
                <span>场均伤害 <strong>${escapeHtml(formatNumber(h.aveDamage ?? 0))}</strong></span>
                <span>场均治疗 <strong>${escapeHtml(formatNumber(h.aveHealing ?? 0))}</strong></span>
              </div>
            </div>`;
        }).join('')}
      </div>`
    : '<div class="hint-text">暂无高频英雄 Top3 数据</div>';

  const teamSizes = Array.isArray(r.teamSizes) ? r.teamSizes : [];
  const teamSizesHtml = teamSizes.length
    ? `<div class="stats-teamsize-list">
        ${teamSizes.map(ts => {
          const sizeNum = Number(ts.size ?? ts.teamSize) || 0;
          const label = String(ts.sizeLabel || ts.label || ts.name || ts.teamSizeText || (sizeNum === 1 ? '单排' : (sizeNum > 1 ? `${sizeNum}排` : '组排')));
          const w = Number(ts.wins ?? ts.winCount ?? 0) || 0;
          const l = Number(ts.losses ?? ts.lossCount ?? 0) || 0;
          const g = ts.games != null ? Number(ts.games) : (ts.matchCount != null ? Number(ts.matchCount) : (w + l));
          const wrNum = normalizeWinRateNum(ts.winRate, w, Math.max(0, g - w), true);
          const wrPct = wrNum !== null ? Math.max(0, Math.min(100, wrNum)) : 0;
          const wrLabel = wrNum !== null ? `${wrNum.toFixed(1)}%` : '-';
          return `
            <div class="stats-teamsize-row">
              <div class="stats-teamsize-head">
                <span><strong>${escapeHtml(label)}</strong> <span class="hint-text">(${escapeHtml(String(g))} 场 · ${escapeHtml(String(w))}胜)</span></span>
                <span style="color:var(--cyan);font-weight:700;">${escapeHtml(wrLabel)}</span>
              </div>
              <div class="wr-bar-track"><div class="wr-bar-fill" style="width:${wrPct.toFixed(1)}%"></div></div>
            </div>`;
        }).join('')}
      </div>`
    : '<div class="hint-text">暂无组排人数胜率数据</div>';

  const ratingDist = Array.isArray(r.ratingDist) ? r.ratingDist : [];
  const ratingChipsHtml = ratingDist.length
    ? `<div class="stats-meta-chips">
        ${ratingDist.map(rd => {
          const name = String(rd.label || rd.name || rd.rankName || rd.tier || rd.rating || '-');
          const val = rd.valueText ?? rd.count ?? rd.games ?? rd.value ?? rd.percent ?? '';
          return `<span class="stats-meta-chip">${escapeHtml(name)}${val !== '' ? ` <strong>${escapeHtml(String(val))}</strong>` : ''}</span>`;
        }).join('')}
      </div>`
    : '<div class="hint-text">暂无评价 / 段位分布数据</div>';

  body.innerHTML = `
    <div class="stats-report-head-bar">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        ${dateRangeText ? `<span class="tag-pill map">周期：${escapeHtml(dateRangeText)}</span>` : ''}
        ${r.fromCache ? '<span class="web-tool-badge">本地缓存</span>' : ''}
      </div>
    </div>
    ${noticeText ? `<div class="result-box info">${escapeHtml(noticeText)}</div>` : ''}
    <div class="stats-report-summary-grid">
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">总场次</span><span class="stats-report-stat-val">${escapeHtml(formatNumber(totalGames))}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">胜场</span><span class="stats-report-stat-val win">${escapeHtml(formatNumber(wins))}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">负场</span><span class="stats-report-stat-val loss">${escapeHtml(formatNumber(losses))}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">综合胜率</span><span class="stats-report-stat-val accent">${escapeHtml(wrText)}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">场均消灭</span><span class="stats-report-stat-val cyan">${escapeHtml(fmtAvg(r.aveKills))}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">场均死亡</span><span class="stats-report-stat-val">${escapeHtml(fmtAvg(r.aveDeaths))}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">场均助攻</span><span class="stats-report-stat-val">${escapeHtml(fmtAvg(r.aveAssists))}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">场均伤害</span><span class="stats-report-stat-val">${escapeHtml(formatNumber(r.aveDamage ?? 0))}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">场均治疗</span><span class="stats-report-stat-val">${escapeHtml(formatNumber(r.aveHealing ?? 0))}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">场均抵挡</span><span class="stats-report-stat-val">${escapeHtml(formatNumber(r.aveResistDamage ?? 0))}</span></div>
    </div>
    <div class="stats-report-section-card">
      <div class="stats-insights-title">
        <span>每日胜负走势</span>
        <span class="hint-text">绿：胜场 · 红：负场</span>
      </div>
      ${buildDailyWinLossSvg(r.daily)}
    </div>
    <div class="stats-report-section-card">
      <div class="stats-insights-title"><span>高频英雄 Top 3</span></div>
      ${top3Html}
    </div>
    <div class="stats-partners-grid">
      <div class="stats-report-section-card">
        <div class="stats-insights-title"><span>黄金拍档（高胜率队友）</span><span class="hint-text">点击跳转查询</span></div>
        ${renderPartnerCardList(r.bestPartners, 'best', '暂无黄金拍档数据')}
      </div>
      <div class="stats-report-section-card">
        <div class="stats-insights-title"><span>毒奶拍档（待磨合队友）</span><span class="hint-text">点击跳转查询</span></div>
        ${renderPartnerCardList(r.worstPartners, 'worst', '暂无毒奶拍档数据')}
      </div>
    </div>
    <div class="stats-report-dist-grid">
      <div class="stats-report-section-card">
        <div class="stats-insights-title"><span>组排人数胜率</span></div>
        ${teamSizesHtml}
      </div>
      <div class="stats-report-section-card">
        <div class="stats-insights-title"><span>对局评价 / 分段分布</span></div>
        ${ratingChipsHtml}
      </div>
    </div>`;

  body.querySelectorAll('.stats-partner-card').forEach(card => {
    card.onclick = () => {
      const tok = card.dataset.customerToken || '';
      const tag = card.dataset.battleTag || '';
      queryDashenPlayer(tok, tag === '-' ? '' : tag);
    };
  });
}

async function loadDashenShareReport(force = false) {
  if (!statsState.auth?.authorized) {
    renderStatsShareReport();
    return;
  }
  if (!force && statsState.reportLoaded && statsState.reportData) {
    renderStatsShareReport();
    return;
  }

  const reqId = ++statsState.reportReqSeq;
  statsState.loadingReport = true;
  const btn = $('btnStatsLoadReport');
  const statusEl = $('statsReportStatus');
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = '正在加载战报...';
  renderStatsShareReport();

  try {
    const qs = new URLSearchParams({
      gameMode: statsState.gameMode || 'sport',
      roleType: statsState.reportRoleType || 'preset',
      timeType: statsState.reportTimeType || 'sevenDays'
    });
    const data = await dashenApi(`/api/dashen/share-report?${qs.toString()}`);
    if (reqId !== statsState.reportReqSeq || !statsState.auth?.authorized) return;
    statsState.reportData = data;
    statsState.reportLoaded = true;
    if (statusEl) statusEl.textContent = data?.fromCache ? '已加载（本地缓存）' : '已更新';
    renderStatsShareReport();
  } catch (err) {
    if (reqId !== statsState.reportReqSeq) return;
    handleStatsRateLimitError(err);
    if (statusEl) statusEl.textContent = `加载失败：${err.message}`;
    const body = $('statsReportBody');
    if (body) body.innerHTML = `<div class="result-box err">战报加载失败：${escapeHtml(err.message)}</div>`;
  } finally {
    if (reqId === statsState.reportReqSeq) {
      statsState.loadingReport = false;
      if (btn) btn.disabled = false;
    }
  }
}

function renderStatsHeroBillboard() {
  const listEl = $('statsHeroBillboardList');
  const statusEl = $('statsHeroBillboardStatus');
  if (!listEl) return;

  if (!statsState.auth?.authorized) {
    if (statusEl) statusEl.textContent = '';
    listEl.innerHTML = '<div class="hint-text">请先完成网易大神扫码登录或手动填入凭证。</div>';
    return;
  }
  if (statsState.loadingBillboard && !statsState.billboardData) {
    listEl.innerHTML = '<div class="hint-text">正在加载英雄榜...</div>';
    return;
  }
  const d = statsState.billboardData;
  if (!d) {
    listEl.innerHTML = '<div class="hint-text">点击“刷新英雄榜”加载英雄排行数据。</div>';
    return;
  }

  const notice = String(d.notice || '').trim();
  const items = Array.isArray(d.items) ? d.items : [];
  const noticeHtml = notice ? `<div class="result-box info" style="margin-bottom:10px;">${escapeHtml(notice)}</div>` : '';
  if (!items.length) {
    listEl.innerHTML = `${noticeHtml}<div class="hint-text">暂无上榜英雄数据</div>`;
    return;
  }

  listEl.innerHTML = `
    ${noticeHtml}
    <table class="stats-board-table">
      <thead>
        <tr>
          <th>排名</th>
          <th>英雄</th>
          <th>职责</th>
          <th>战力分</th>
          <th>称号 / 战区</th>
          <th>胜率 / 场次</th>
          <th>更新时间</th>
        </tr>
      </thead>
      <tbody>
        ${items.map(it => {
          const icon = safeImageUrl(it.heroIcon || it.iconUrl);
          const rankNum = Number(it.rankNum) || 0;
          const isTop3 = rankNum > 0 && rankNum <= 3;
          const rankLabel = rankNum > 0 ? `#${rankNum}` : (it.rankNum ?? '-');
          const games = Number(it.games ?? 0) || 0;
          const hWins = it.wins != null ? Number(it.wins) : undefined;
          const hLosses = it.losses != null ? Number(it.losses) : (hWins !== undefined && games > 0 ? Math.max(0, games - hWins) : undefined);
          const wr = formatWinRate(it.winRate, hWins, hLosses, true);
          const badgeParts = [it.rankTitle, it.areaName].filter(Boolean).join(' · ');
          return `
            <tr>
              <td><span class="stats-rank-num ${isTop3 ? 'top3' : ''}">${escapeHtml(String(rankLabel))}</span></td>
              <td>
                <div class="hero-cell">
                  ${icon ? `<img class="hero-cell-icon" src="${escapeHtml(icon)}" alt="${escapeHtml(it.heroName || '')}" onerror="this.style.display='none'" />` : ''}
                  <strong>${escapeHtml(it.heroName || '-')}</strong>
                </div>
              </td>
              <td>${it.roleName ? `<span class="tag-pill">${escapeHtml(it.roleName)}</span>` : '-'}</td>
              <td><strong style="color:var(--accent);">${escapeHtml(formatNumber(it.score ?? 0))}</strong></td>
              <td>${badgeParts ? escapeHtml(badgeParts) : '-'}</td>
              <td>${escapeHtml(wr)} <span class="hint-text">(${escapeHtml(String(games))}场)</span></td>
              <td class="hint-text">${escapeHtml(it.updatedAtText || '-')}</td>
            </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

async function loadDashenHeroBillboard(force = false) {
  if (!statsState.auth?.authorized) {
    renderStatsHeroBillboard();
    return;
  }
  const token = statsState.customerToken || '';
  if (!force && statsState.billboardLoaded && statsState.billboardToken === token && statsState.billboardData) {
    renderStatsHeroBillboard();
    return;
  }

  const reqId = ++statsState.billboardReqSeq;
  statsState.loadingBillboard = true;
  const btn = $('btnStatsLoadBillboard');
  const statusEl = $('statsHeroBillboardStatus');
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = '正在加载...';
  renderStatsHeroBillboard();

  try {
    const qs = new URLSearchParams({ customerToken: token });
    const data = await dashenApi(`/api/dashen/hero-billboard?${qs.toString()}`);
    if (reqId !== statsState.billboardReqSeq || !statsState.auth?.authorized) return;
    statsState.billboardData = data;
    statsState.billboardLoaded = true;
    statsState.billboardToken = token;
    if (statusEl) {
      statusEl.textContent = `${token ? '当前查询玩家' : '默认账号'}${data?.fromCache ? ' · 缓存' : ''}`;
    }
    renderStatsHeroBillboard();
  } catch (err) {
    if (reqId !== statsState.billboardReqSeq) return;
    handleStatsRateLimitError(err);
    if (statusEl) statusEl.textContent = `加载失败：${err.message}`;
    const listEl = $('statsHeroBillboardList');
    if (listEl) listEl.innerHTML = `<div class="result-box err">英雄榜加载失败：${escapeHtml(err.message)}</div>`;
  } finally {
    if (reqId === statsState.billboardReqSeq) {
      statsState.loadingBillboard = false;
      if (btn) btn.disabled = false;
    }
  }
}

function renderStatsProvinceRank() {
  const bannerEl = $('statsProvinceSelfBanner');
  const listEl = $('statsProvinceRankList');
  const statusEl = $('statsProvinceRankStatus');
  if (!listEl) return;

  if (!statsState.auth?.authorized) {
    if (statusEl) statusEl.textContent = '';
    if (bannerEl) {
      bannerEl.classList.add('hidden');
      bannerEl.innerHTML = '';
    }
    listEl.innerHTML = '<div class="hint-text">请先完成网易大神扫码登录或手动填入凭证。</div>';
    return;
  }

  if (statsState.loadingProvince && !statsState.provinceData) {
    if (bannerEl) bannerEl.classList.add('hidden');
    listEl.innerHTML = '<div class="hint-text">正在加载省榜排行榜...</div>';
    return;
  }

  const d = statsState.provinceData;
  if (!d) {
    if (bannerEl) bannerEl.classList.add('hidden');
    listEl.innerHTML = '<div class="hint-text">点击“查询省榜”加载省市或全国战区榜单。</div>';
    return;
  }

  const notice = String(d.notice || '').trim();
  const self = d.selfEntry && typeof d.selfEntry === 'object' ? d.selfEntry : null;
  if (bannerEl) {
    if (self || notice) {
      bannerEl.classList.remove('hidden');
      const selfTag = self ? String(self.battleTag || self.name || '我的排名') : '';
      const selfRank = self && (self.rankNum ?? self.rank) ? `#${self.rankNum ?? self.rank}` : '未上榜';
      const selfScore = self && (self.score ?? self.rating) != null ? ` · ${formatNumber(self.score ?? self.rating)}` : '';
      const selfTitle = self && (self.rankText || self.rankTitle || self.tierName) ? ` · ${self.rankText || self.rankTitle || self.tierName}` : '';
      const selfTok = String(self?.customerToken || '').trim();
      const canClickSelf = Boolean(self && (selfTok || (self.battleTag && self.battleTag !== '-')));
      bannerEl.innerHTML = `
        <div>
          ${self ? `<strong>我的省榜：</strong>${canClickSelf
            ? `<button type="button" class="stats-player-link" id="btnProvinceSelfLink" data-customer-token="${escapeHtml(selfTok)}" data-battle-tag="${escapeHtml(self.battleTag || '')}">${escapeHtml(selfTag)}</button>`
            : escapeHtml(selfTag)} <span class="tag-pill season">${escapeHtml(selfRank)}</span>${escapeHtml(selfScore)}${escapeHtml(selfTitle)}` : ''}
          ${notice ? `<div class="hint-text" style="margin-top:${self ? '4px' : '0'};">${escapeHtml(notice)}</div>` : ''}
        </div>
        ${d.fromCache ? '<span class="web-tool-badge">本地缓存</span>' : ''}`;
      const selfLink = $('btnProvinceSelfLink');
      if (selfLink) {
        selfLink.onclick = () => queryDashenPlayer(selfLink.dataset.customerToken || '', selfLink.dataset.battleTag || '');
      }
    } else {
      bannerEl.classList.add('hidden');
      bannerEl.innerHTML = '';
    }
  }

  const items = Array.isArray(d.items) ? d.items : (Array.isArray(d.entries) ? d.entries : (Array.isArray(d.ranks) ? d.ranks : []));
  if (!items.length) {
    listEl.innerHTML = '<div class="hint-text">当前地区或职责暂无上榜玩家数据</div>';
    return;
  }

  listEl.innerHTML = `
    <table class="stats-board-table">
      <thead>
        <tr>
          <th>排名</th>
          <th>玩家</th>
          <th>段位 / 分数</th>
          <th>地区 / 英雄</th>
          <th>胜率 / 场次</th>
        </tr>
      </thead>
      <tbody>
        ${items.map((row, idx) => {
          const rankVal = Number(row.rankNum ?? row.rank ?? row.rankNo ?? (idx + 1)) || (idx + 1);
          const isTop3 = rankVal > 0 && rankVal <= 3;
          const tag = String(row.battleTag || row.name || row.nickName || '-').trim();
          const tok = String(row.customerToken || '').trim();
          const icon = safeImageUrl(row.iconUrl || row.avatarUrl);
          const clickable = Boolean(tok || (tag && tag !== '-'));
          const rankText = String(row.rankText || row.rankTitle || row.tierName || '').trim();
          const score = row.score ?? row.rating ?? row.sr;
          const areaHero = [row.areaName || row.province, row.heroName || row.roleName].filter(Boolean).join(' · ');
          const games = row.games ?? row.matchCount;
          const rWins = row.wins != null ? Number(row.wins) : undefined;
          const rLosses = row.losses != null ? Number(row.losses) : (rWins !== undefined && games != null ? Math.max(0, Number(games) - rWins) : undefined);
          const wr = row.winRate != null || rWins != null ? formatWinRate(row.winRate, rWins, rLosses, true) : '';
          return `
            <tr class="stats-leaderboard-row ${clickable ? 'clickable' : ''}" data-customer-token="${escapeHtml(tok)}" data-battle-tag="${escapeHtml(tag)}">
              <td><span class="stats-rank-num ${isTop3 ? 'top3' : ''}">#${escapeHtml(String(rankVal))}</span></td>
              <td>
                <div class="hero-cell">
                  ${icon ? `<img class="hero-cell-icon" src="${escapeHtml(icon)}" alt="${escapeHtml(tag)}" onerror="this.style.display='none'" />` : ''}
                  ${clickable
                    ? `<button type="button" class="stats-player-link" data-customer-token="${escapeHtml(tok)}" data-battle-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
                    : `<span>${escapeHtml(tag)}</span>`}
                </div>
              </td>
              <td>
                ${rankText ? renderRankBadge(rankText, true) : ''}
                ${score != null && score !== '' ? ` <strong style="color:var(--accent);">${escapeHtml(formatNumber(score))}</strong>` : (!rankText ? '-' : '')}
              </td>
              <td class="hint-text">${areaHero ? escapeHtml(areaHero) : '-'}</td>
              <td>${wr ? `${escapeHtml(wr)}${games != null ? ` <span class="hint-text">(${escapeHtml(String(games))}场)</span>` : ''}` : (games != null ? `${escapeHtml(String(games))}场` : '-')}</td>
            </tr>`;
        }).join('')}
      </tbody>
    </table>`;

  listEl.querySelectorAll('.stats-leaderboard-row.clickable').forEach(tr => {
    tr.onclick = (e) => {
      const linkBtn = e.target.closest('.stats-player-link');
      const tok = linkBtn ? (linkBtn.dataset.customerToken || '') : (tr.dataset.customerToken || '');
      const tag = linkBtn ? (linkBtn.dataset.battleTag || '') : (tr.dataset.battleTag || '');
      queryDashenPlayer(tok, tag === '-' ? '' : tag);
    };
  });
}

async function loadDashenProvinceRank(force = false) {
  if (!statsState.auth?.authorized) {
    renderStatsProvinceRank();
    return;
  }
  if (!force && statsState.provinceLoaded && statsState.provinceData) {
    renderStatsProvinceRank();
    return;
  }

  const reqId = ++statsState.provinceReqSeq;
  statsState.loadingProvince = true;
  const btn = $('btnStatsLoadProvince');
  const statusEl = $('statsProvinceRankStatus');
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = '正在查询...';
  renderStatsProvinceRank();

  try {
    const roleType = $('statsProvinceRoleSelect')?.value || statsState.provinceRoleType || 'preset';
    const province = $('statsProvinceSelect')?.value ?? statsState.provinceName ?? '';
    statsState.provinceRoleType = roleType;
    statsState.provinceName = province;
    const qs = new URLSearchParams({ roleType, province });
    const data = await dashenApi(`/api/dashen/province-rank?${qs.toString()}`);
    if (reqId !== statsState.provinceReqSeq || !statsState.auth?.authorized) return;
    statsState.provinceData = data;
    statsState.provinceLoaded = true;
    if (statusEl) {
      statusEl.textContent = `${province || '全国'} · ${roleType === 'open' ? '开放职责' : '预设职责'}${data?.fromCache ? ' · 缓存' : ''}`;
    }
    renderStatsProvinceRank();
  } catch (err) {
    if (reqId !== statsState.provinceReqSeq) return;
    handleStatsRateLimitError(err);
    if (statusEl) statusEl.textContent = `查询失败：${err.message}`;
    const listEl = $('statsProvinceRankList');
    if (listEl) listEl.innerHTML = `<div class="result-box err">省榜加载失败：${escapeHtml(err.message)}</div>`;
  } finally {
    if (reqId === statsState.provinceReqSeq) {
      statsState.loadingProvince = false;
      if (btn) btn.disabled = false;
    }
  }
}

async function clearDashenAuth() {
  if (!confirm('确定要退出并清除本地保存的网易大神授权凭证吗？')) return;
  try {
    await dashenApi('/api/dashen/auth-clear', { method: 'POST', body: '{}' });
    resetStatsAccount();
    await refreshStatsAuthStatus();
    showToast('已退出并清除网易大神授权');
  } catch (err) {
    showToast(`清除授权失败：${err.message}`);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.onclick = () => closeModal(btn.dataset.close);
  });
  document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });
  ['searchInput', 'heroFilter', 'mapFilter', 'seasonFilter', 'timeRangeFilter', 'dateFrom', 'dateTo', 'sortSelect', 'favOnly'].forEach(id => {
    $(id).addEventListener('input', () => { renderHeroStatsBar(); renderGallery(); });
    $(id).addEventListener('change', () => {
      if (id === 'timeRangeFilter') {
        $('customDateWrap').classList.toggle('hidden', $('timeRangeFilter').value !== 'custom');
      }
      renderHeroStatsBar();
      renderGallery();
    });
  });
  document.querySelectorAll('.speed-btn').forEach(btn => {
    btn.onclick = () => {
      $('videoPlayer').playbackRate = Number(btn.dataset.rate);
      document.querySelectorAll('.speed-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    };
  });
  document.querySelectorAll('#exportModeGrid .mode-card').forEach(c => {
    c.onclick = () => selectExportMode(c.dataset.mode);
  });
  document.querySelectorAll('#expDestToggle .exp-dest-btn').forEach(btn => {
    btn.onclick = () => selectExportDest(btn.dataset.dest);
  });
  document.querySelectorAll('.size-preset-btn').forEach(btn => {
    btn.onclick = () => {
      $('expTargetSizeMb').value = btn.dataset.mb;
      if (Number(btn.dataset.mb) <= 10 && $('expCustomRes').value === '1080') {
        $('expCustomRes').value = '720';
        $('expCustomFps').value = '30';
      }
      updateTargetBitrateHint();
    };
  });
  ['expTargetSizeMb', 'expCustomRes', 'expCustomFps'].forEach(id => {
    $(id).addEventListener('input', updateTargetBitrateHint);
    $(id).addEventListener('change', updateTargetBitrateHint);
  });
  document.querySelectorAll('.tpl-btn').forEach(btn => {
    btn.onclick = () => {
      if (!state.exportVideo) return;
      $('expFileName').value = buildTemplateName(state.exportVideo, btn.dataset.tpl);
      updateExportPreview();
    };
  });

  $('expFileName').oninput = updateExportPreview;
  $('btnRefresh').onclick = loadAll;
  $('dirInfo').onclick = () => api('/api/files/reveal', {
    method: 'POST',
    body: JSON.stringify({ path: state.status?.activeVideoPath || '' })
  });
  $('btnQuickSwitchDir').onclick = async () => {
    const res = await api('/api/dialog/pick-folder', {
      method: 'POST',
      body: JSON.stringify({ initialDir: state.status?.activeVideoPath || '' })
    });
    if (!res.path) return;
    await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ ...state.settings, customVideoDir: res.path })
    });
    showToast('已切换浏览目录');
    await loadAll();
  };
  $('btnRestoreGameDir').onclick = async () => {
    await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ ...state.settings, customVideoDir: '' })
    });
    showToast('已恢复跟随游戏目录');
    await loadAll();
  };
  $('btnOpenMigrate').onclick = openMigrateModal;
  $('btnEmptyMigrate').onclick = openMigrateModal;
  $('btnOpenIniModal').onclick = openIniModal;
  $('btnOpenMemoModal').onclick = openMemoModal;
  $('btnOpenLinksModal').onclick = openLinksModal;
  document.querySelectorAll('#moduleSwitcher .module-tab').forEach(btn => {
    btn.onclick = () => switchModule(btn.dataset.module);
  });
  $('btnStatsWebLogin').onclick = loginDashenWebView;
  $('btnStatsToggleManual').onclick = () => $('statsManualBox').classList.toggle('hidden');
  $('btnStatsSaveManual').onclick = saveDashenManual;
  $('btnStatsLogout').onclick = clearDashenAuth;
  $('btnStatsQuery').onclick = () => {
    resetStatsQueryData(true);
    queryPlayerStats(1);
  };
  $('btnStatsQuerySelf').onclick = () => {
    const auth = statsState.auth;
    if (!auth?.authorized) {
      showToast('请先完成网易大神扫码登录或手动填入凭证');
      return;
    }
    const selfTag = auth.savedBattleTag || '';
    $('statsBattleTagInput').value = selfTag;
    resetStatsQueryData(true);
    queryPlayerStats(1, {
      append: false,
      selfOverride: true,
      customerTokenOverride: '',
      battleTagOverride: selfTag
    });
  };
  $('btnStatsLoadFriends').onclick = () => loadStatsFriends(true);
  $('statsFriendsSort').onchange = () => {
    statsState.friendsSort = $('statsFriendsSort').value || 'match_cnt';
    statsState.friendsLoaded = false;
    loadStatsFriends(true);
  };
  $('statsFriendsSearch').oninput = () => {
    statsState.friendsSearch = $('statsFriendsSearch').value;
    renderStatsFriends();
  };
  $('btnStatsToggleFriends').onclick = () => {
    statsState.friendsCollapsed = !statsState.friendsCollapsed;
    renderStatsFriends();
  };
  $('btnStatsClearCache').onclick = clearDashenCache;
  $('btnStatsRefreshNow').onclick = () => {
    const samePlayer = $('statsBattleTagInput').value.trim() === statsState.battleTag;
    queryPlayerStats(1, {
      refresh: true,
      selfOverride: samePlayer && statsState.lastSelfMode,
      customerTokenOverride: samePlayer ? statsState.customerToken : ''
    });
  };
  document.querySelectorAll('#statsEmptyQuickActions [data-quick-subtab]').forEach(btn => {
    btn.onclick = () => {
      setStatsSubTab(btn.dataset.quickSubtab);
      $('statsDetailsSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  });
  $('statsBattleTagInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      resetStatsQueryData(true);
      queryPlayerStats(1);
    }
  });
  const requeryStatsAfterFilterChange = (hadProfile, wasSelf, prevToken, prevTag) => {
    const inputTag = $('statsBattleTagInput').value.trim();
    if (inputTag) {
      const sameAsPrev = prevTag && inputTag.toLowerCase() === prevTag.toLowerCase();
      queryPlayerStats(1, {
        append: false,
        selfOverride: wasSelf && sameAsPrev,
        customerTokenOverride: sameAsPrev ? prevToken : ''
      });
    } else if (wasSelf) {
      queryPlayerStats(1, { append: false, selfOverride: true, customerTokenOverride: '', battleTagOverride: '' });
    } else if (hadProfile && (prevToken || prevTag)) {
      queryPlayerStats(1, { append: false, customerTokenOverride: prevToken, battleTagOverride: prevTag });
    } else {
      renderStatsResults();
    }
  };
  document.querySelectorAll('#statsModeToggle .mode-seg-btn').forEach(btn => {
    btn.onclick = () => {
      const next = btn.dataset.mode;
      if (next === statsState.gameMode) return;
      const hadProfile = Boolean(statsState.profile);
      const wasSelf = Boolean(statsState.lastSelfMode);
      const prevToken = statsState.customerToken || '';
      const prevTag = statsState.battleTag || '';
      setStatsGameMode(next);
      resetStatsQueryData(true);
      statsState.reportLoaded = false;
      if (statsState.auth?.authorized) {
        statsState.friendsLoaded = false;
        if (!statsState.friendsCollapsed) {
          loadStatsFriends(false);
        }
        if (statsState.activeSubtab === 'report') {
          loadDashenShareReport(true);
        }
      }
      requeryStatsAfterFilterChange(hadProfile, wasSelf, prevToken, prevTag);
    };
  });
  $('statsSeasonSelect').onchange = () => {
    const hadProfile = Boolean(statsState.profile);
    const wasSelf = Boolean(statsState.lastSelfMode);
    const prevToken = statsState.customerToken || '';
    const prevTag = statsState.battleTag || '';
    resetStatsQueryData(true);
    if (statsState.auth?.authorized) {
      statsState.friendsLoaded = false;
      if (!statsState.friendsCollapsed) {
        loadStatsFriends(false);
      }
    }
    requeryStatsAfterFilterChange(hadProfile, wasSelf, prevToken, prevTag);
  };
  document.querySelectorAll('#statsSubTabs .stats-subtab').forEach(btn => {
    btn.onclick = () => setStatsSubTab(btn.dataset.subtab);
  });
  document.querySelectorAll('#statsReportTimeToggle .report-time-btn').forEach(btn => {
    btn.onclick = () => {
      const next = btn.dataset.timeType || 'sevenDays';
      if (next === statsState.reportTimeType) return;
      statsState.reportTimeType = next;
      document.querySelectorAll('#statsReportTimeToggle .report-time-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      statsState.reportLoaded = false;
      loadDashenShareReport(true);
    };
  });
  document.querySelectorAll('#statsReportRoleToggle .report-role-btn').forEach(btn => {
    btn.onclick = () => {
      const next = btn.dataset.roleType || 'preset';
      if (next === statsState.reportRoleType) return;
      statsState.reportRoleType = next;
      document.querySelectorAll('#statsReportRoleToggle .report-role-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      statsState.reportLoaded = false;
      loadDashenShareReport(true);
    };
  });
  $('btnStatsLoadReport').onclick = () => loadDashenShareReport(true);
  $('btnStatsLoadBillboard').onclick = () => loadDashenHeroBillboard(true);
  $('btnStatsLoadProvince').onclick = () => loadDashenProvinceRank(true);
  $('statsProvinceSelect').onchange = () => {
    statsState.provinceLoaded = false;
    loadDashenProvinceRank(true);
  };
  $('statsProvinceRoleSelect').onchange = () => {
    statsState.provinceLoaded = false;
    loadDashenProvinceRank(true);
  };
  document.querySelectorAll('#statsMatchResultToggle .stats-res-filter-btn').forEach(btn => {
    btn.onclick = () => {
      statsState.matchResultFilter = btn.dataset.resFilter || 'all';
      document.querySelectorAll('#statsMatchResultToggle .stats-res-filter-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      renderStatsMatchList();
    };
  });
  $('statsMatchRoleFilter').onchange = () => {
    statsState.matchRoleFilter = $('statsMatchRoleFilter').value;
    renderStatsMatchList();
  };
  $('statsMatchHeroSearch').oninput = () => {
    statsState.matchHeroQuery = $('statsMatchHeroSearch').value;
    renderStatsMatchList();
  };
  document.querySelectorAll('#statsHeroQueueToggle .hero-queue-btn').forEach(btn => {
    btn.onclick = () => {
      statsState.heroQueueFilter = btn.dataset.queue || 'all';
      document.querySelectorAll('#statsHeroQueueToggle .hero-queue-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      renderStatsHeroTable();
    };
  });
  document.querySelectorAll('#statsHeroMetricToggle .hero-metric-btn').forEach(btn => {
    btn.onclick = () => {
      statsState.heroMetricMode = btn.dataset.metric || 'ave';
      document.querySelectorAll('#statsHeroMetricToggle .hero-metric-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      renderStatsHeroTable();
    };
  });
  $('statsAutoRefreshChk').onchange = syncStatsAutoRefresh;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopStatsAutoRefresh(false);
    } else if (state.activeModule === 'stats') {
      syncStatsAutoRefresh();
      if ((statsState.auth?.cooldownRemainingSec || 0) > 0) {
        refreshStatsAuthStatus();
      }
    }
  });
  $('btnStatsLoadMore').onclick = () => {
    const params = getCurrentStatsQueryParams();
    if (statsState.lastQueryKey && statsState.lastQueryKey !== params.queryKey) {
      resetStatsQueryData();
      queryPlayerStats(1);
    } else {
      queryPlayerStats(statsState.page + 1, {
        append: true,
        selfOverride: statsState.lastSelfMode,
        customerTokenOverride: statsState.customerToken
      });
    }
  };
  $('btnMemoNew').onclick = () => startNewMemoForm();
  $('btnMemoAddHeroRow').onclick = () => addMemoHeroRow();
  $('btnMemoSave').onclick = saveCurrentMemo;
  $('btnMemoDelete').onclick = deleteCurrentMemo;
  $('memoDpi').oninput = updateEdpiPreview;
  $('memoSens').oninput = updateEdpiPreview;
  $('btnMemoCopyText').onclick = async () => {
    const m = collectMemoForm();
    const lines = [
      `【OW2 账号控制备忘】${m.accountName}${m.battleTag ? ` (${m.battleTag})` : ''}`,
      `DPI: ${m.mouseDpi} | 灵敏度: ${m.globalSensitivity} (eDPI ${Math.round(m.mouseDpi * m.globalSensitivity)})${m.scopedSensitivity ? ` | 开镜: ${m.scopedSensitivity}%` : ''}`,
      `准星: ${m.crosshairType} / ${m.crosshairColor} / 粗细${m.crosshairThickness} / 长度${m.crosshairLength} / 间距${m.crosshairGap} / 透明度${m.crosshairOpacity}% / 点${m.crosshairDotSize}`
    ];
    for (const h of m.heroOverrides) {
      lines.push(`- ${h.hero}: 灵敏度=${h.sensitivity ?? '全局'} 开镜=${h.scopedSensitivity ?? '-'} 准星=${h.crosshairNote || '-'} 改键=${h.keybindNote || '-'}`);
    }
    if (m.generalNotes) lines.push(`备注: ${m.generalNotes}`);
    await navigator.clipboard.writeText(lines.join('\n'));
    showToast('已复制文本摘要到剪贴板');
  };
  $('btnMemoExportJson').onclick = () => {
    const blob = new Blob([JSON.stringify({ memos: state.controlMemos }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ow_control_memos_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('btnMemoImportJson').onclick = () => $('memoImportFile').click();
  $('memoImportFile').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const memos = Array.isArray(parsed) ? parsed : (parsed.memos || []);
      const res = await api('/api/memos/controls/import', { method: 'POST', body: JSON.stringify({ memos }) });
      showToast(`已导入 ${res.count || 0} 条账号备忘`);
      await openMemoModal();
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    } finally {
      e.target.value = '';
    }
  };
  $('btnSaveIniConfig').onclick = saveIniConfig;
  document.querySelectorAll('[data-ini-preset]').forEach(btn => {
    btn.onclick = () => applyIniPreset(btn.dataset.iniPreset);
  });
  $('btnOpenSettings').onclick = openSettingsModal;
  $('btnSaveMeta').onclick = saveCurrentMetadata;
  $('btnPrevVideo').onclick = () => openNeighborVideo(-1);
  $('btnNextVideo').onclick = () => openNeighborVideo(1);
  $('btnPlayerExport').onclick = () => {
    const v = state.currentVideo;
    closeModal('playerModal');
    if (v) openExportModal(v);
  };
  $('btnPlayerTrimExport').onclick = () => {
    const v = state.currentVideo;
    const curTime = $('videoPlayer').currentTime || 0;
    closeModal('playerModal');
    if (v) openExportModal(v, curTime);
  };
  $('btnDeleteVideo').onclick = async () => {
    const v = state.currentVideo;
    if (!v || !confirm(`确定将 "${v.fileName}" 移入回收站吗？`)) return;
    await api(`/api/videos?name=${encodeURIComponent(v.id)}`, { method: 'DELETE' });
    closeModal('playerModal');
    showToast('已移入回收站');
    await loadAll();
  };
  $('expTrimIntro').onchange = syncTrimModeUi;
  $('expTrimOutro').onchange = syncTrimModeUi;
  $('expOutroSec').oninput = () => {
    const val = Number($('expOutroSec').value);
    if (!Number.isFinite(val) || val < 0) return;
    if ($('expOutroMode').value === 'full') state.outroFullSec = val;
    else state.outroKeepSec = val;
  };
  $('expOutroMode').onchange = () => {
    $('expOutroSec').value = $('expOutroMode').value === 'full' ? state.outroFullSec : state.outroKeepSec;
  };
  $('btnToggleManualTrim').onclick = () => {
    state.manualTrimMode = !state.manualTrimMode;
    syncTrimModeUi();
  };
  $('btnAutoCut').onclick = async () => {
    if (!state.exportVideo) return;
    const requestId = ++state.cutReqSeq;
    const btn = $('btnAutoCut');
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '识别中...';
    try {
      const cut = await api('/api/auto-cut', {
        method: 'POST',
        body: JSON.stringify({ videoId: state.exportVideo.id })
      });
      if (requestId !== state.cutReqSeq || state.exportActive) return;
      $('expIntroSec').value = cut.introEndSec;
      state.outroKeepSec = cut.outroKeepLogoTrimSec;
      state.outroFullSec = cut.outroFullTrimSec;
      $('expOutroSec').value = $('expOutroMode').value === 'full' ? state.outroFullSec : state.outroKeepSec;
      if (state.manualTrimMode) {
        $('expTrimStart').value = cut.introEndSec;
        $('expTrimEnd').value = $('expOutroMode').value === 'full' ? cut.outroStartSec : cut.outroLogoEndSec;
      }
      showToast(cut.message);
    } catch (err) {
      if (requestId === state.cutReqSeq) showToast(`识别失败：${err.message}`);
    } finally {
      if (requestId === state.cutReqSeq) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  };
  $('btnSaveTrimDefault').onclick = async () => {
    const introVal = Number($('expIntroSec').value);
    const curOutro = Number($('expOutroSec').value);
    const mode = $('expOutroMode').value || 'keep_logo';
    const updated = {
      ...state.settings,
      defaultTrimIntro: $('expTrimIntro').checked,
      defaultIntroSec: Number.isFinite(introVal) && introVal >= 0 ? introVal : 5.2,
      defaultTrimOutro: $('expTrimOutro').checked,
      defaultOutroMode: mode,
      defaultOutroKeepLogoSec: mode === 'keep_logo' && Number.isFinite(curOutro) && curOutro >= 0 ? curOutro : state.outroKeepSec,
      defaultOutroFullSec: mode === 'full' && Number.isFinite(curOutro) && curOutro >= 0 ? curOutro : state.outroFullSec
    };
    await api('/api/settings', { method: 'POST', body: JSON.stringify(updated) });
    state.settings = updated;
    showToast('已保存为默认裁剪设置');
  };
  $('btnClearTrim').onclick = () => {
    state.manualTrimMode = false;
    $('expTrimIntro').checked = false;
    $('expTrimOutro').checked = false;
    $('expTrimStart').value = '';
    $('expTrimEnd').value = '';
    syncTrimModeUi();
  };

  $('btnToggleBatch').onclick = () => {
    state.batchMode = !state.batchMode;
    if (!state.batchMode) state.selectedIds.clear();
    renderGallery();
  };
  $('btnBatchSelectAll').onclick = () => {
    for (const card of $('videoGrid').children) setCardSelected(card, true);
    renderBatchBar();
  };
  $('btnBatchClear').onclick = () => {
    state.selectedIds.clear();
    for (const card of $('videoGrid').children) setCardSelected(card, false);
    renderBatchBar();
  };
  $('btnBatchTag').onclick = async () => {
    const ids = selectedVisibleVideos().map(v => v.id);
    const tag = $('batchTagInput').value.trim();
    if (!ids.length || !tag) { showToast('请先选择视频并输入标签'); return; }
    try {
      await tagSelectedVideos(ids, tag);
      $('batchTagInput').value = '';
    } catch (err) {
      showToast(err.message);
    }
  };
  $('btnBatchExport').onclick = () => {
    const selected = selectedVisibleVideos();
    if (!selected.length) { showToast('请先选择要导出的视频'); return; }
    openExportModal(selected[0], null, selected);
  };
  $('btnBatchDelete').onclick = deleteSelectedVideos;

  $('btnClearCache').onclick = async () => {
    const res = await api('/api/cache/clear', { method: 'POST', body: '{}' });
    showToast(`已清理 ${res.removed || 0} 张缩略图缓存`);
    await refreshCacheInfo();
  };
  $('btnCheckUpdate').onclick = checkForAppUpdate;
  $('btnTopCheckUpdate').onclick = checkForAppUpdate;
  $('appVersionPill').onclick = checkForAppUpdate;
  window.addEventListener('resize', syncTopbarHeight);
  syncTopbarHeight();
  const topbarEl = document.querySelector('.topbar');
  if (topbarEl && typeof ResizeObserver === 'function') {
    new ResizeObserver(syncTopbarHeight).observe(topbarEl);
  }

  document.addEventListener('keydown', (e) => {
    const playerOpen = !$('playerModal').classList.contains('hidden');
    if (e.key === 'Escape') {
      const ctxMenu = $('potgContextMenu');
      if (ctxMenu && !ctxMenu.classList.contains('hidden')) {
        hidePotgContextMenu();
        return;
      }
      ['playerModal', 'exportModal', 'migrateModal', 'settingsModal', 'iniModal', 'memoModal', 'linksModal'].forEach(id => {
        if (!$(id).classList.contains('hidden')) closeModal(id);
      });
      return;
    }
    if (!playerOpen) return;
    const tag = document.activeElement?.tagName;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveCurrentMetadata();
      return;
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const p = $('videoPlayer');
    if (e.key === ' ') {
      e.preventDefault();
      if (p.paused) p.play(); else p.pause();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      p.currentTime = Math.max(0, p.currentTime - 3);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      p.currentTime = Math.min(p.duration || p.currentTime + 3, p.currentTime + 3);
    }
  });

  window.addEventListener('focus', () => {
    const anyModalOpen = ['playerModal', 'exportModal', 'migrateModal', 'settingsModal', 'iniModal', 'memoModal', 'linksModal']
      .some(id => !$(id).classList.contains('hidden'));
    if (state.activeModule === 'potg' && !anyModalOpen && !state.batchMode) loadAll();
  });

  $('btnOpenDir').onclick = () => api('/api/files/reveal', {
    method: 'POST',
    body: JSON.stringify({ path: state.status?.activeVideoPath || '' })
  });
  $('btnStartExport').onclick = startExport;
  $('btnCancelExport').onclick = async () => {
    const jobId = state.exportJobId;
    if (!jobId) return;
    state.exportCancelRequested = true;
    $('btnCancelExport').disabled = true;
    try {
      await api(`/api/export/cancel?jobId=${encodeURIComponent(jobId)}`, { method: 'POST' });
    } catch (err) {
      if (state.exportJobId !== jobId) return;
      $('btnCancelExport').disabled = false;
      showToast(`取消当前任务失败：${err.message}`);
    }
  };
  $('btnQuickExpCancel').onclick = async () => {
    if (!state.quickExportJobId) return;
    $('btnQuickExpCancel').disabled = true;
    try {
      await api(`/api/export/cancel?jobId=${encodeURIComponent(state.quickExportJobId)}`, { method: 'POST' });
    } catch (err) {
      $('btnQuickExpCancel').disabled = false;
      showToast(`取消失败：${err.message}`);
    }
  };
  $('btnQuickExpRecopy').onclick = async () => {
    if (!state.quickExportLastOutputPath) return;
    try {
      await api('/api/files/copy-clipboard', { method: 'POST', body: JSON.stringify({ path: state.quickExportLastOutputPath }) });
      showToast('已重新复制到剪贴板，可直接 Ctrl+V 发送！');
    } catch (err) {
      showToast(`复制失败：${err.message}`);
    }
  };
  $('btnQuickExpClose').onclick = hideQuickExportToast;
  $('btnCopyExportedFile').onclick = async () => {
    if (!state.lastExportedPath) return;
    try {
      if (state.clipboardJobIds.length) {
        await copyBatchToClipboard();
      } else {
        await api('/api/files/copy-clipboard', { method: 'POST', body: JSON.stringify({ path: state.lastExportedPath }) });
      }
      showToast('已复制到剪贴板，可直接 Ctrl+V 发微信/QQ！');
    } catch (err) {
      showToast(`复制失败：${err.message}`);
    }
  };
  $('btnRevealExported').onclick = () => state.lastExportedPath && api('/api/files/reveal', {
    method: 'POST',
    body: JSON.stringify({ path: state.lastExportedPath })
  });
  $('btnPickExportDir').onclick = () => pickFolderInto('expOutputDir');
  $('btnPickMigrateDir').onclick = () => pickFolderInto('migTargetDir');
  $('btnExecuteMigrate').onclick = executeMigrate;
  $('btnPickSetExportDir').onclick = () => pickFolderInto('setExportDir');
  $('btnPickCustomVideoDir').onclick = () => pickFolderInto('setCustomVideoDir');
  $('btnPickFfmpeg').onclick = async () => {
    const res = await api('/api/dialog/pick-file', {
      method: 'POST',
      body: JSON.stringify({ initialPath: $('setFfmpegPath').value.trim() })
    });
    if (res.path) $('setFfmpegPath').value = res.path;
  };
  $('btnSaveSettings').onclick = saveSettings;

  // POTG Video Card Right-Click Context Menu (POTG module only)
  $('videoGrid').addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.video-card[data-id]');
    if (!card) return;
    e.preventDefault();
    const video = state.videos.find(v => v.id === card.dataset.id);
    if (!video) {
      hidePotgContextMenu();
      return;
    }
    openPotgContextMenu(video, e.clientX, e.clientY);
  });
  document.addEventListener('click', (e) => {
    const menu = $('potgContextMenu');
    if (!menu || menu.classList.contains('hidden')) return;
    if (!menu.contains(e.target)) hidePotgContextMenu();
  });
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('#videoGrid .video-card[data-id]')) {
      hidePotgContextMenu();
    }
  });
  window.addEventListener('scroll', hidePotgContextMenu, { capture: true, passive: true });
  window.addEventListener('resize', hidePotgContextMenu);

  populateStatsSeasons();
  let initialModule = 'potg';
  try {
    if (localStorage.getItem(STATS_MODULE_STORAGE_KEY) === 'stats') initialModule = 'stats';
  } catch { /* ignore */ }
  switchModule(initialModule);
  loadAll();
});
