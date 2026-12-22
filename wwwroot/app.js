const isPlayerPopupMode = new URLSearchParams(window.location.search).get('view') === 'player';
if (isPlayerPopupMode && document.body) {
  document.body.classList.add('player-popup-mode');
}
const popupHistory = [];
let popupReady = false;
let pendingPopupTarget = null;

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
  dupScanReqSeq: 0,
  currentVideo: null,
  playerProbeReqSeq: 0,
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
  lastExportJobId: '',
  quickExportJobId: null,
  quickExportActive: false,
  quickExportAutoHideTimer: null,
  quickExportLastOutputPath: '',
  controlMemos: [],
  detectedBattleNetAccounts: [],
  activeMemoId: '',
  appVersion: '',
  appEdition: '',
  checkingUpdate: false,
  clipInSec: null,
  clipOutSec: null,
  clipLoop: false,
  concatVideos: [],
  concatDest: 'clipboard',
  concatJobId: null,
  concatActive: false,
  concatLastOutputPath: '',
  lastConcatJobId: ''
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
  fillSelect($('batchHeroSelect'), state.heroes, '改英雄...');
  fillSelect($('batchMapSelect'), state.maps, '改地图...');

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

async function batchFavoriteSelected(favorite) {
  const ids = selectedVisibleVideos().map(v => v.id);
  if (!ids.length) { showToast('请先选择要操作的视频'); return; }
  try {
    const result = await api('/api/videos/batch-meta', { method: 'POST', body: JSON.stringify({ ids, favorite }) });
    const missing = result.missing ? `，${result.missing} 个文件已不可用` : '';
    const actionLabel = favorite ? '收藏' : '取消收藏';
    showToast(`已批量${actionLabel} ${result.updated ?? ids.length} 个视频${missing}`);
    await loadAll();
  } catch (err) {
    showToast(err.message);
  }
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
  const highlightType = $('highlightTypeFilter').value;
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
    if (highlightType === '__untagged__') {
      if (Array.isArray(v.metadata?.tags) && v.metadata.tags.length > 0) return false;
    } else if (highlightType && (v.detectedHighlightType || '') !== highlightType) {
      return false;
    }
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
    if (sort === 'longest') return ((Number(b.durationSec) || 0) - (Number(a.durationSec) || 0)) || (videoTimestampMs(b) - videoTimestampMs(a));
    if (sort === 'hero') return effectiveHero(a).localeCompare(effectiveHero(b), 'zh-CN');
    return videoTimestampMs(b) - videoTimestampMs(a);
  });
  return list;
}

// 文件被替换或切换目录后，浏览器需要重新加载同名视频和缩略图。
function mediaQuery(video) {
  return `name=${encodeURIComponent(video.id)}&v=${encodeURIComponent(video.mediaVersion)}`;
}

function hasActiveVideoFilters() {
  return Boolean(
    $('searchInput')?.value.trim() ||
    $('heroFilter')?.value ||
    $('mapFilter')?.value ||
    $('seasonFilter')?.value ||
    $('highlightTypeFilter')?.value ||
    $('timeRangeFilter')?.value ||
    $('favOnly')?.checked ||
    state.activeTagFilter
  );
}

function updateResetFiltersButton() {
  const btn = $('btnResetFilters');
  if (btn) btn.classList.toggle('hidden', !hasActiveVideoFilters());
}

function renderGallery() {
  const list = getFilteredVideos();
  updateResetFiltersButton();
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
    const durSec = Number(v.durationSec) || 0;
    const durationBadge = durSec > 0
      ? `<span class="thumb-duration-badge">${escapeHtml(formatProbeDuration(durSec))}</span>`
      : '';

    card.innerHTML = `
      <div class="thumb-wrap" data-action="play">
        ${thumbHtml}
        <span class="hero-badge">${escapeHtml(hero)}</span>
        <button class="fav-star ${v.metadata?.favorite ? 'active' : ''}" data-action="fav" title="收藏">★</button>
        ${selectBadge}
        <span class="size-badge">${formatBytes(v.sizeBytes)}</span>
        ${durationBadge}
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
      audioMode: 'keep',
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
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="copy-path" data-ctx-action="copy-path">${escapeHtml('📋 复制文件路径')}</button>`);
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="quick-rename">${escapeHtml('✏️ 快速改标题')}</button>`);
  parts.push(`<button type="button" class="context-menu-item" role="menuitem" data-ctx="quick-tag">${escapeHtml('🏷 快速打标签')}</button>`);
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
        } else if (action === 'copy-path') {
          const filePath = video.fullPath || video.path || '';
          if (!filePath) throw new Error('未找到视频文件路径');
          const ok = await copyTextSafe(filePath);
          if (!ok) throw new Error('复制失败');
          showToast('已复制视频路径');
        } else if (action === 'reveal') {
          await revealFile(video.id);
        } else if (action === 'quick-rename') {
          const curAlias = video.metadata?.alias || '';
          const nextAlias = prompt('请输入新的自定义标题 / 别名（留空则恢复默认文件名）：', curAlias);
          if (nextAlias === null) return;
          const meta = { ...(video.metadata || {}), alias: nextAlias.trim() };
          await api('/api/videos/metadata', {
            method: 'POST',
            body: JSON.stringify({ id: video.id, metadata: meta })
          });
          video.metadata = meta;
          renderGallery();
          showToast(meta.alias ? '标题已更新' : '已恢复默认标题');
        } else if (action === 'quick-tag') {
          const tag = prompt(`请输入要为 "${effectiveTitle(video)}" 添加的标签：`, '');
          const cleanTag = (tag || '').trim();
          if (!cleanTag) return;
          await tagSelectedVideos([video.id], cleanTag);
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

function formatClipSec(sec) {
  if (sec === null || !Number.isFinite(sec)) return '--';
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  return mins > 0 ? `${mins}:${rem.toFixed(1).padStart(4, '0')}` : `${rem.toFixed(1)}s`;
}

function updatePlayerClipTrackUi() {
  const p = $('videoPlayer');
  const dur = p && Number.isFinite(p.duration) && p.duration > 0 ? p.duration : 0;
  const cur = p && Number.isFinite(p.currentTime) ? p.currentTime : 0;
  const playhead = $('playerClipPlayhead');
  const rangeFill = $('playerClipRangeFill');
  const inMarker = $('playerClipInMarker');
  const outMarker = $('playerClipOutMarker');
  if (!playhead || !rangeFill || !inMarker || !outMarker) return;

  const toPct = (sec) => Math.max(0, Math.min(100, (sec / dur) * 100));
  playhead.style.left = dur > 0 ? `${toPct(cur)}%` : '0%';

  const inSec = state.clipInSec;
  const outSec = state.clipOutSec;
  const hasIn = dur > 0 && inSec !== null && Number.isFinite(inSec);
  const hasOut = dur > 0 && outSec !== null && Number.isFinite(outSec);

  inMarker.classList.toggle('hidden', !hasIn);
  if (hasIn) inMarker.style.left = `${toPct(inSec)}%`;

  outMarker.classList.toggle('hidden', !hasOut);
  if (hasOut) outMarker.style.left = `${toPct(outSec)}%`;

  if (hasIn && hasOut && outSec > inSec) {
    const startPct = toPct(inSec);
    const endPct = toPct(outSec);
    rangeFill.classList.remove('hidden');
    rangeFill.style.left = `${startPct}%`;
    rangeFill.style.width = `${Math.max(0.5, endPct - startPct)}%`;
  } else {
    rangeFill.classList.add('hidden');
  }
}

function updatePlayerClipBar() {
  const inSec = state.clipInSec;
  const outSec = state.clipOutSec;
  const hasAny = inSec !== null || outSec !== null;
  const hasValidRange = inSec !== null && outSec !== null && outSec > inSec + 0.1;
  if (!hasAny) {
    $('playerClipRangeText').textContent = '未设选区';
  } else {
    const durText = hasValidRange ? ` (${(outSec - inSec).toFixed(1)}s)` : '';
    $('playerClipRangeText').textContent = `${formatClipSec(inSec)} → ${formatClipSec(outSec)}${durText}`;
  }
  $('btnClipLoopToggle').classList.toggle('active', !!state.clipLoop);
  $('btnClipExport').disabled = !hasAny;
  if ($('btnClipExportGif')) $('btnClipExportGif').disabled = !hasAny;
  updatePlayerClipTrackUi();
}

function setClipInPoint() {
  const p = $('videoPlayer');
  const cur = Number.isFinite(p.currentTime) ? p.currentTime : 0;
  state.clipInSec = Number(cur.toFixed(1));
  if (state.clipOutSec !== null && state.clipOutSec <= state.clipInSec + 0.1) {
    state.clipOutSec = null;
  }
  updatePlayerClipBar();
  showToast(`已设入点：${formatClipSec(state.clipInSec)}`);
}

function setClipOutPoint() {
  const p = $('videoPlayer');
  const cur = Number.isFinite(p.currentTime) ? p.currentTime : 0;
  if (state.clipInSec !== null && cur <= state.clipInSec + 0.1) {
    showToast('出点须比入点晚 0.1 秒以上');
    return;
  }
  state.clipOutSec = Number(cur.toFixed(1));
  updatePlayerClipBar();
  showToast(`已设出点：${formatClipSec(state.clipOutSec)}`);
}

async function setPlayerCoverFrame() {
  const v = state.currentVideo;
  if (!v) return;
  const btn = $('btnPlayerSetCover');
  btn.disabled = true;
  try {
    const cur = Number.isFinite($('videoPlayer').currentTime) ? $('videoPlayer').currentTime : 0;
    const res = await api('/api/videos/thumb-frame', {
      method: 'POST',
      body: JSON.stringify({ videoId: v.id, timeSec: cur })
    });
    if (res && res.mediaVersion !== undefined) {
      v.mediaVersion = res.mediaVersion;
      const cards = $('videoGrid').querySelectorAll('.video-card[data-id]');
      let updated = false;
      for (const card of cards) {
        if (card.dataset.id === v.id) {
          const img = card.querySelector('.thumb-wrap img');
          if (img) {
            img.src = `/media/thumb?${mediaQuery(v)}`;
            updated = true;
          }
        }
      }
      if (!updated) renderGallery();
    }
    showToast('已将当前画面设为卡片封面');
  } catch (err) {
    showToast(`设置封面失败：${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function snapshotPlayerFrame() {
  const v = state.currentVideo;
  if (!v) return;
  const btn = $('btnPlayerSnapshot');
  btn.disabled = true;
  try {
    const cur = Number.isFinite($('videoPlayer').currentTime) ? $('videoPlayer').currentTime : 0;
    await api('/api/videos/snapshot', {
      method: 'POST',
      body: JSON.stringify({ videoId: v.id, timeSec: cur, copyToClipboard: true })
    });
    showToast('已截图复制到剪贴板，可直接 Ctrl+V 粘贴！');
  } catch (err) {
    showToast(`截图失败：${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function saveSnapshotPlayerFrame() {
  const v = state.currentVideo;
  if (!v) return;
  const btn = $('btnPlayerSaveSnapshot');
  if (!btn) return;
  btn.disabled = true;
  try {
    const cur = Number.isFinite($('videoPlayer').currentTime) ? $('videoPlayer').currentTime : 0;
    const res = await api('/api/videos/snapshot', {
      method: 'POST',
      body: JSON.stringify({
        videoId: v.id,
        timeSec: cur,
        copyToClipboard: false,
        outputDir: state.settings?.defaultExportDir || ''
      })
    });
    const outPath = String(res?.outputPath || '').trim();
    const fileName = outPath ? outPath.split(/[\\/]/).pop() : '';
    showToast(fileName ? `已保存原画截图：${fileName}` : '已保存原画截图到导出目录');
  } catch (err) {
    showToast(`存图失败：${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

function formatProbeDuration(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (!s) return '';
  const total = Math.round(s);
  const m = Math.floor(total / 60);
  const rem = total % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

async function fetchPlayerMediaSpecs(v) {
  const box = $('playerMediaSpecs');
  if (!box) return;
  const reqSeq = ++state.playerProbeReqSeq;
  box.classList.add('hidden');
  box.innerHTML = '';
  if (!v?.id) return;
  try {
    const probe = await api(`/api/videos/probe?id=${encodeURIComponent(v.id)}`);
    if (reqSeq !== state.playerProbeReqSeq) return;
    if (!probe || !probe.available) return;
    const pills = [];
    const w = Number(probe.width) || 0;
    const h = Number(probe.height) || 0;
    if (w > 0 && h > 0) pills.push(`${w}×${h}`);
    const fps = Number(probe.fps) || 0;
    if (fps > 0) pills.push(`${Math.round(fps * 10) / 10} fps`);
    const br = Number(probe.bitrateKbps) || 0;
    if (br > 0) {
      pills.push(br >= 1000 ? `${(br / 1000).toFixed(1)} Mbps` : `${Math.round(br)} kbps`);
    }
    const vCodec = String(probe.videoCodec || '').trim();
    if (vCodec) pills.push(vCodec);
    if (probe.hasAudio === false) {
      pills.push('无音轨');
    } else {
      const aCodec = String(probe.audioCodec || '').trim();
      if (aCodec) pills.push(aCodec);
    }
    const dur = formatProbeDuration(probe.durationSec);
    if (dur) pills.push(dur);
    if (!pills.length) return;
    box.innerHTML = pills.map(p => `<span class="media-spec-pill">${escapeHtml(p)}</span>`).join('');
    box.classList.remove('hidden');
  } catch {
    if (reqSeq === state.playerProbeReqSeq) {
      box.classList.add('hidden');
      box.innerHTML = '';
    }
  }
}

async function copyTextSafe(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copyCurrentPlayerCaption() {
  const v = state.currentVideo;
  if (!v) return;
  const hero = String($('metaHero')?.value || effectiveHero(v) || '守望先锋').trim();
  const map = String($('metaMap')?.value || effectiveMap(v) || '').trim();
  const title = String($('metaAlias')?.value || '').trim() || v.fileName.replace(/\.(mp4|webm)$/i, '');
  const selectedPresets = [...$('metaPresetTags').querySelectorAll('.chip.active')].map(b => b.textContent.trim()).filter(Boolean);
  const custom = $('metaCustomTags').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const tags = [...new Set([...selectedPresets, ...custom])];
  const header = `【${hero}${map ? ' · ' + map : ''}】${title}`;
  const caption = tags.length ? `${header} ${tags.map(t => `#${t}`).join(' ')}` : header;
  const ok = await copyTextSafe(caption);
  showToast(ok ? '已复制分享文案' : '复制文案失败，请手动复制');
}

function openPlayerModal(v) {
  state.currentVideo = v;
  state.cutReqSeq++;
  fetchPlayerMediaSpecs(v);
  const autoCutBtn = $('btnPlayerAutoCut');
  if (autoCutBtn) {
    autoCutBtn.disabled = false;
    autoCutBtn.textContent = '✨ 自动切点';
  }
  state.clipInSec = null;
  state.clipOutSec = null;
  state.clipLoop = false;
  updatePlayerClipBar();
  $('playerTitle').textContent = effectiveTitle(v);
  $('playerOrigName').textContent = `原文件：${v.fileName}`;

  const player = $('videoPlayer');
  try {
    const savedVol = localStorage.getItem('ow_player_volume');
    if (savedVol !== null) {
      const vol = Number(savedVol);
      if (Number.isFinite(vol) && vol >= 0 && vol <= 1) player.volume = vol;
    }
    const savedMuted = localStorage.getItem('ow_player_muted');
    if (savedMuted !== null) player.muted = savedMuted === 'true';
  } catch { /* ignore */ }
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

function selectExportDest(dest, persist = false) {
  const target = dest === 'folder' ? 'folder' : 'clipboard';
  state.exportDest = target;
  if (persist) {
    try { localStorage.setItem('ow_exp_dest', target); } catch { /* ignore */ }
  }
  document.querySelectorAll('#expDestToggle .exp-dest-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.dest === target);
  });
  $('expOutputDirRow').classList.toggle('hidden', target !== 'folder');
  $('expClipboardHint').classList.toggle('hidden', target !== 'clipboard');
  $('btnStartExport').textContent = target === 'clipboard' ? '导出并复制到剪贴板' : '开始导出';
}

function clearExportPreview(wrapId, btnId, showLabel) {
  const wrap = $(wrapId);
  if (wrap) {
    wrap.querySelectorAll('video').forEach(v => {
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* ignore */ }
    });
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
  }
  const btn = $(btnId);
  if (btn && showLabel) btn.textContent = showLabel;
}

function toggleExportPreview(wrapId, btnId, jobId, outputPath, isGifFallbackLabel, showLabel) {
  const wrap = $(wrapId);
  const btn = $(btnId);
  if (!wrap || !btn) return;
  const isHidden = wrap.classList.contains('hidden');
  if (!isHidden) {
    clearExportPreview(wrapId, btnId, showLabel);
    return;
  }
  if (!jobId) {
    showToast('暂无可预览的导出成品');
    return;
  }
  const url = `/media/export-preview?jobId=${encodeURIComponent(jobId)}&t=${Date.now()}`;
  const isGif = String(outputPath || '').toLowerCase().endsWith('.gif');
  if (isGif) {
    wrap.innerHTML = `<img src="${url}" alt="${escapeHtml(isGifFallbackLabel)}" />`;
  } else {
    wrap.innerHTML = `<video src="${url}" controls playsinline autoplay loop></video>`;
  }
  wrap.classList.remove('hidden');
  btn.textContent = '隐藏预览';
}

function openExportModal(v, initialTrimStart = null, queueList = null, initialTrimEnd = null) {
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
  state.lastExportJobId = '';
  state.clipboardJobIds = [];
  clearExportPreview('exportPreviewWrap', 'btnPreviewExported', '▶ 预览成品');

  $('expOutputDir').value = state.settings?.defaultExportDir || '';
  const tpl = state.settings?.namingTemplate || '{hero}_{date}_{alias}';
  $('expFileName').disabled = state.exportQueue.length > 1;
  $('expFileName').value = state.exportQueue.length > 1 ? tpl : buildTemplateName(state.exportVideo, tpl);

  // Default preset: 1080p 60fps target_size 24MB, restore saved dest/audio prefs
  $('expCustomRes').value = '1080';
  $('expCustomFps').value = '60';
  $('expTargetSizeMb').value = '24';
  let savedAudioMode = 'keep';
  let savedDest = 'clipboard';
  try {
    const a = localStorage.getItem('ow_exp_audio_mode');
    if (a === 'keep' || a === 'mute' || a === 'normalize') savedAudioMode = a;
    const d = localStorage.getItem('ow_exp_dest');
    if (d === 'clipboard' || d === 'folder') savedDest = d;
  } catch { /* ignore */ }
  $('expAudioMode').value = savedAudioMode;
  if ($('expSpeed')) $('expSpeed').value = '1';
  selectExportDest(savedDest, false);

  const ffOk = !!state.status?.ffmpegAvailable;
  state.outroKeepSec = state.settings?.defaultOutroKeepLogoSec ?? 4.5;
  state.outroFullSec = state.settings?.defaultOutroFullSec ?? 7.4;

  if (initialTrimStart != null || initialTrimEnd != null) {
    state.manualTrimMode = true;
    $('expTrimIntro').checked = false;
    $('expTrimOutro').checked = false;
    $('expTrimStart').value = initialTrimStart != null && initialTrimStart > 0.2 ? initialTrimStart.toFixed(1) : '';
    $('expTrimEnd').value = initialTrimEnd != null && initialTrimEnd > 0.2 ? initialTrimEnd.toFixed(1) : '';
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
  const speed = Math.max(0.25, parseFloat($('expSpeed')?.value || '1') || 1);
  const audioKbps = mb <= 12 ? 96 : 128;
  const estDur = 15.0 / speed; // Typical trimmed POTG duration adjusted by playback speed
  const videoKbps = Math.max(250, Math.floor(mb * 8192 * 0.92 / estDur) - audioKbps);
  let warn = '';
  if ((res === '1080' || res === 'orig') && (fps === '60' || fps === 'orig') && videoKbps < 1800) {
    warn = ' · 当前分辨率/帧率下码率偏低，建议降至 720p 或 30fps 以保清晰度';
  }
  const speedHint = speed !== 1 ? ` · ${speed}x 变速后约 ${estDur.toFixed(1)} 秒` : '';
  $('targetBitrateHint').textContent = `按 ~15 秒片段估算${speedHint}：视频码率约 ${videoKbps} kbps + 音频 ${audioKbps} kbps（尊重当前自选分辨率与帧率）${warn}`;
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
    audioMode: $('expAudioMode').value || 'keep',
    speed: parseFloat($('expSpeed')?.value || '1') || 1,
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
  state.lastExportJobId = '';
  clearExportPreview('exportPreviewWrap', 'btnPreviewExported', '▶ 预览成品');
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
      state.lastExportJobId = job.jobId || '';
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
    $('btnPreviewExported').classList.toggle('hidden', !state.lastExportJobId);
    body.inert = false;
    cancel.classList.add('hidden');
    $('btnStartExport').disabled = false;
  }
}

function selectConcatDest(dest) {
  const target = dest === 'folder' ? 'folder' : 'clipboard';
  state.concatDest = target;
  document.querySelectorAll('#concatDestToggle .concat-dest-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.dest === target);
  });
  $('concatOutputDirRow').classList.toggle('hidden', target !== 'folder');
  $('btnStartConcat').textContent = target === 'clipboard' ? '合并并复制到剪贴板' : '开始合并导出';
}

function updateConcatDurationSummary() {
  const el = $('concatDurationSummary');
  if (!el) return;
  const list = state.concatVideos || [];
  const trimIntroChecked = !!$('concatTrimIntro')?.checked;
  const trimOutroChecked = !!$('concatTrimOutro')?.checked;
  const introRaw = Number($('concatIntroSec')?.value);
  const outroRaw = Number($('concatOutroSec')?.value);
  const introSub = trimIntroChecked && Number.isFinite(introRaw) && introRaw > 0 ? introRaw : 0;
  const outroSub = trimOutroChecked && Number.isFinite(outroRaw) && outroRaw > 0 ? outroRaw : 0;

  let knownCount = 0;
  let rawTotal = 0;
  let trimmedTotal = 0;
  for (const v of list) {
    const dur = Number(v?.durationSec);
    if (Number.isFinite(dur) && dur > 0) {
      knownCount++;
      rawTotal += dur;
      trimmedTotal += Math.max(0.5, dur - introSub - outroSub);
    }
  }
  if (knownCount === 0) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  const hasTrim = introSub > 0 || outroSub > 0;
  const knownNote = knownCount < list.length ? `（${knownCount} 段已知时长）` : '';
  const summary = hasTrim
    ? `共 ${list.length} 段${knownNote} · 原始总长 ${formatProbeDuration(rawTotal)} · 裁剪后预计约 ${formatProbeDuration(trimmedTotal)}`
    : `共 ${list.length} 段${knownNote} · 原始总长 ${formatProbeDuration(rawTotal)}`;
  el.textContent = summary;
  el.classList.remove('hidden');
}

function renderConcatClipList() {
  const list = state.concatVideos || [];
  const box = $('concatClipList');
  if (!list.length) {
    box.innerHTML = '<div class="hint-text" style="padding:8px;">暂无已选片段</div>';
  } else {
    box.innerHTML = list.map((v, idx) => {
      const hero = effectiveHero(v) || '未识别英雄';
      const date = v.detectedDate || '';
      const title = effectiveTitle(v);
      const durNum = Number(v.durationSec);
      const durPill = Number.isFinite(durNum) && durNum > 0
        ? `<span class="concat-clip-dur">${escapeHtml(formatProbeDuration(durNum))}</span>`
        : '';
      return `<div class="concat-clip-row" data-idx="${idx}">
        <span class="concat-clip-idx">${idx + 1}</span>
        <div class="concat-clip-meta">
          <div class="concat-clip-title" title="${escapeHtml(v.fileName)}">${escapeHtml(title)}${durPill}</div>
          <div class="concat-clip-sub">${escapeHtml(hero)}${date ? ` · ${escapeHtml(date)}` : ''} · ${escapeHtml(formatBytes(v.sizeBytes))}</div>
        </div>
        <div class="concat-clip-actions">
          <button type="button" class="chip concat-move-up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} title="上移">↑</button>
          <button type="button" class="chip concat-move-down" data-idx="${idx}" ${idx === list.length - 1 ? 'disabled' : ''} title="下移">↓</button>
          <button type="button" class="chip concat-remove" data-idx="${idx}" title="移除">✕</button>
        </div>
      </div>`;
    }).join('');

    box.querySelectorAll('.concat-move-up').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.idx);
        if (i <= 0) return;
        const tmp = state.concatVideos[i - 1];
        state.concatVideos[i - 1] = state.concatVideos[i];
        state.concatVideos[i] = tmp;
        renderConcatClipList();
      };
    });
    box.querySelectorAll('.concat-move-down').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.idx);
        if (i >= state.concatVideos.length - 1) return;
        const tmp = state.concatVideos[i + 1];
        state.concatVideos[i + 1] = state.concatVideos[i];
        state.concatVideos[i] = tmp;
        renderConcatClipList();
      };
    });
    box.querySelectorAll('.concat-remove').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.idx);
        state.concatVideos.splice(i, 1);
        renderConcatClipList();
      };
    });
  }
  $('btnStartConcat').disabled = state.concatActive || list.length < 2;
  updateConcatDurationSummary();
}

function openConcatModal(videos) {
  if (state.concatActive) {
    $('concatModal').classList.remove('hidden');
    showToast('已有集锦合并任务正在进行');
    return;
  }
  if (!state.status?.ffmpegAvailable) {
    showToast('未检测到 FFmpeg，无法合并高光集锦（请先配置 FFmpeg 或使用完整版）');
    return;
  }
  state.concatVideos = [...(videos || [])];
  state.concatLastOutputPath = '';
  state.lastConcatJobId = '';
  clearExportPreview('concatPreviewWrap', 'btnPreviewConcat', '▶ 预览集锦');
  const today = new Date().toISOString().slice(0, 10);
  $('concatOutputName').value = `OW_高光集锦_${today}`;
  $('concatRes').value = '1080';
  $('concatFps').value = '60';
  $('concatAudioMode').value = 'keep';
  $('concatTargetSizeMb').value = '';
  $('concatTrimIntro').checked = false;
  $('concatIntroSec').value = state.settings?.defaultIntroSec ?? 5.2;
  $('concatTrimOutro').checked = true;
  $('concatOutroSec').value = state.settings?.defaultOutroKeepLogoSec ?? 4.5;
  $('concatOutputDir').value = state.settings?.defaultExportDir || '';
  $('concatProgressBox').classList.add('hidden');
  $('concatDoneActions').classList.add('hidden');
  $('btnCancelConcat').classList.add('hidden');
  selectConcatDest('clipboard');
  renderConcatClipList();
  $('concatModal').classList.remove('hidden');
}

async function startConcatExport() {
  if (state.concatActive) return;
  if (!state.concatVideos || state.concatVideos.length < 2) {
    showToast('至少需要选择 2 个视频片段');
    return;
  }
  const targetMbRaw = $('concatTargetSizeMb').value.trim();
  let targetSizeMb = null;
  if (targetMbRaw) {
    const val = Number(targetMbRaw);
    if (!Number.isFinite(val) || val < 1 || val > 500) {
      showToast('目标体积应为 1 至 500 MB');
      return;
    }
    targetSizeMb = val;
  }
  const introSec = Number($('concatIntroSec').value);
  const outroSec = Number($('concatOutroSec').value);
  const payload = {
    videoIds: state.concatVideos.map(v => v.id),
    outputName: $('concatOutputName').value.trim() || `OW_高光集锦_${new Date().toISOString().slice(0, 10)}`,
    outputDir: $('concatOutputDir').value.trim(),
    outputToClipboard: state.concatDest === 'clipboard',
    resolution: $('concatRes').value || '1080',
    fps: $('concatFps').value || '60',
    audioMode: $('concatAudioMode').value || 'keep',
    targetSizeMb,
    trimIntroSec: $('concatTrimIntro').checked && Number.isFinite(introSec) && introSec > 0 ? introSec : null,
    trimOutroSec: $('concatTrimOutro').checked && Number.isFinite(outroSec) && outroSec > 0 ? outroSec : null
  };

  state.concatActive = true;
  state.concatLastOutputPath = '';
  state.lastConcatJobId = '';
  clearExportPreview('concatPreviewWrap', 'btnPreviewConcat', '▶ 预览集锦');
  $('concatProgressBox').classList.remove('hidden');
  $('concatDoneActions').classList.add('hidden');
  $('btnStartConcat').disabled = true;
  const cancelBtn = $('btnCancelConcat');
  cancelBtn.classList.remove('hidden');
  cancelBtn.disabled = true;
  const body = document.querySelector('#concatModal .modal-body');
  if (body) body.inert = true;

  const update = (pct, msg) => {
    $('concatProgressFill').style.width = `${pct}%`;
    $('concatProgressPct').textContent = `${pct}%`;
    $('concatProgressText').textContent = msg;
  };
  try {
    update(0, `正在启动集锦合并（${payload.videoIds.length} 段）...`);
    const initial = await api('/api/export/concat', { method: 'POST', body: JSON.stringify(payload) });
    state.concatJobId = initial.jobId;
    cancelBtn.disabled = false;
    const job = await waitForExport(initial, update);
    state.concatJobId = null;
    update(job.progressPercent, job.message);
    if (job.state === 'completed') {
      state.concatLastOutputPath = job.outputPath || '';
      state.lastConcatJobId = job.jobId || '';
      const sizeText = job.outputSizeBytes ? ` (${formatBytes(job.outputSizeBytes)})` : '';
      const destText = job.copiedToClipboard
        ? ' · 已复制到剪贴板，可直接 Ctrl+V 发微信/QQ'
        : (job.outputPath ? ` -> ${job.outputPath}` : '');
      $('concatProgressText').textContent = `${job.message}${sizeText}${destText}`;
      showToast(job.copiedToClipboard ? '集锦合并完成，已复制到剪贴板' : '集锦合并完成');
    }
  } catch (err) {
    $('concatProgressText').textContent = `合并失败：${err.message}`;
    showToast(`合并失败：${err.message}`);
  } finally {
    state.concatJobId = null;
    state.concatActive = false;
    if (body) body.inert = false;
    cancelBtn.classList.add('hidden');
    $('concatDoneActions').classList.toggle('hidden', !state.concatLastOutputPath);
    $('btnPreviewConcat').classList.toggle('hidden', !state.lastConcatJobId);
    $('btnStartConcat').disabled = state.concatVideos.length < 2;
  }
}

function openPotgStatsModal() {
  state.dupScanReqSeq++;
  const videos = state.videos || [];
  const totalCount = videos.length;
  const totalBytes = videos.reduce((acc, v) => acc + (v.sizeBytes || 0), 0);
  const totalDurationSec = videos.reduce((s, v) => s + (Number(v.durationSec) > 0 ? Number(v.durationSec) : 0), 0);
  const formatTotalDuration = (sec) => {
    const total = Math.round(Number(sec) || 0);
    if (total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}小时${String(m).padStart(2, '0')}分`;
    if (m > 0) return `${m}分${String(s).padStart(2, '0')}秒`;
    return `${s}秒`;
  };
  const totalDurationKpi = totalDurationSec > 0
    ? `<div class="potg-kpi-card"><div class="potg-kpi-val">${escapeHtml(formatTotalDuration(totalDurationSec))}</div><div class="potg-kpi-label">总录制时长</div></div>`
    : '';
  const favCount = videos.filter(v => !!v.metadata?.favorite).length;
  const taggedCount = videos.filter(v => Array.isArray(v.metadata?.tags) && v.metadata.tags.length > 0).length;
  const dates = videos.map(v => v.detectedDate).filter(Boolean).sort();
  const dateSpan = dates.length
    ? (dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]} ~ ${dates[dates.length - 1]}`)
    : '暂无';

  const countBy = (fn) => {
    const map = new Map();
    for (const v of videos) {
      const k = fn(v);
      if (!k) continue;
      map.set(k, (map.get(k) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  };

  const topHeroes = countBy(v => effectiveHero(v) || '未识别英雄').slice(0, 10);
  const topMaps = countBy(v => effectiveMap(v) || '未知地图').slice(0, 10);
  const typeCounts = countBy(v => v.detectedHighlightType || '其他/未识别');
  const seasonCounts = countBy(v => v.seasonLabel || '未知赛季').slice(0, 12);

  // Monthly trend (latest up to 10 active YYYY-MM months, chronological)
  const monthMap = new Map();
  for (const v of videos) {
    const rawDate = v.detectedDate || '';
    let ym = '';
    const m = rawDate.match(/^(\d{4}-\d{2})/);
    if (m) {
      ym = m[1];
    } else {
      const ts = videoTimestampMs(v);
      if (ts > 0) {
        const d = new Date(ts);
        ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      }
    }
    if (!ym) continue;
    const prev = monthMap.get(ym) || { count: 0, bytes: 0 };
    prev.count += 1;
    prev.bytes += (v.sizeBytes || 0);
    monthMap.set(ym, prev);
  }
  const monthlyItems = [...monthMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-10);

  // Largest files TOP 8
  const largestVideos = [...videos]
    .sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0))
    .slice(0, 8);

  const renderMonthlyTrend = () => {
    if (!monthlyItems.length) return '<div class="hint-text">暂无数据</div>';
    const maxCnt = Math.max(1, ...monthlyItems.map(([, info]) => info.count));
    return `<div class="potg-month-list">${monthlyItems.map(([ym, info]) => {
      const pct = Math.max(4, Math.round((info.count / maxCnt) * 100));
      return `<div class="potg-month-row">
        <span class="potg-month-label">${escapeHtml(ym)}</span>
        <span class="potg-bar-track"><span class="potg-bar-fill month" style="width:${pct}%"></span></span>
        <span class="potg-month-meta">${info.count} 个 · ${escapeHtml(formatBytes(info.bytes))}</span>
      </div>`;
    }).join('')}</div>`;
  };

  const renderLargestVideos = () => {
    if (!largestVideos.length) return '<div class="hint-text">暂无数据</div>';
    return `<div class="potg-large-list">${largestVideos.map(v => {
      const hero = effectiveHero(v) || '未识别英雄';
      const date = v.detectedDate || '';
      const sub = `${hero}${date ? ` · ${date}` : ''}`;
      return `<div class="potg-large-row">
        <div class="potg-large-meta">
          <div class="potg-large-title" title="${escapeHtml(v.fileName)}">${escapeHtml(effectiveTitle(v))}</div>
          <div class="potg-large-sub">${escapeHtml(sub)}</div>
        </div>
        <span class="potg-large-size">${escapeHtml(formatBytes(v.sizeBytes))}</span>
        <button type="button" class="chip chip-accent potg-compress-btn" data-video-id="${escapeHtml(v.id)}">压制瘦身</button>
      </div>`;
    }).join('')}</div>`;
  };

  const renderBars = (items, kind) => {
    if (!items.length) return '<div class="hint-text">暂无数据</div>';
    const max = items[0][1] || 1;
    return `<div class="potg-bar-list">${items.map(([name, cnt]) => {
      const pct = Math.max(4, Math.round((cnt / max) * 100));
      const filterAttr = kind === 'hero'
        ? `data-filter-hero="${escapeHtml(name === '未识别英雄' ? '' : name)}"`
        : `data-filter-map="${escapeHtml(name === '未知地图' ? '' : name)}"`;
      const cls = kind === 'map' ? 'potg-bar-fill map' : 'potg-bar-fill';
      return `<button type="button" class="potg-bar-row" ${filterAttr} title="点击筛选：${escapeHtml(name)}">
        <span class="potg-bar-name">${escapeHtml(name)}</span>
        <span class="potg-bar-track"><span class="${cls}" style="width:${pct}%"></span></span>
        <span class="potg-bar-count">${cnt}</span>
      </button>`;
    }).join('')}</div>`;
  };

  const renderChips = (items) => {
    if (!items.length) return '<div class="hint-text">暂无数据</div>';
    return `<div class="potg-chip-row">${items.map(([name, cnt]) =>
      `<span class="potg-stat-chip">${escapeHtml(name)} <strong>${cnt}</strong></span>`
    ).join('')}</div>`;
  };

  const body = $('potgStatsBody');
  body.innerHTML = `
    <div class="potg-stats-kpis">
      <div class="potg-kpi-card"><div class="potg-kpi-val">${totalCount}</div><div class="potg-kpi-label">总视频数</div></div>
      <div class="potg-kpi-card"><div class="potg-kpi-val">${escapeHtml(formatBytes(totalBytes))}</div><div class="potg-kpi-label">总占用空间</div></div>
      ${totalDurationKpi}
      <div class="potg-kpi-card"><div class="potg-kpi-val">${favCount}</div><div class="potg-kpi-label">收藏数</div></div>
      <div class="potg-kpi-card"><div class="potg-kpi-val">${taggedCount}</div><div class="potg-kpi-label">已打标签</div></div>
      <div class="potg-kpi-card"><div class="potg-kpi-val" style="font-size:12px;line-height:1.35;">${escapeHtml(dateSpan)}</div><div class="potg-kpi-label">录制时间跨度</div></div>
    </div>
    <div class="potg-stats-grid">
      <div class="potg-stats-card">
        <div class="potg-stats-card-title">Top 10 英雄（点击筛选）</div>
        ${renderBars(topHeroes, 'hero')}
      </div>
      <div class="potg-stats-card">
        <div class="potg-stats-card-title">Top 10 地图（点击筛选）</div>
        ${renderBars(topMaps, 'map')}
      </div>
    </div>
    <div class="potg-stats-grid">
      <div class="potg-stats-card">
        <div class="potg-stats-card-title">录制类型分布</div>
        ${renderChips(typeCounts)}
      </div>
      <div class="potg-stats-card">
        <div class="potg-stats-card-title">国服赛季分布</div>
        ${renderChips(seasonCounts)}
      </div>
    </div>
    <div class="potg-stats-card potg-stats-card-full">
      <div class="potg-stats-card-title">按月录制趋势（最近 10 个活跃月份）</div>
      ${renderMonthlyTrend()}
    </div>
    <div class="potg-stats-card potg-stats-card-full">
      <div class="potg-stats-card-title">体积 TOP 8 大视频</div>
      ${renderLargestVideos()}
    </div>
  `;

  body.querySelectorAll('.potg-compress-btn').forEach(btn => {
    btn.onclick = () => {
      const vid = btn.dataset.videoId;
      const target = (state.videos || []).find(v => v.id === vid);
      if (!target) return;
      closeModal('potgStatsModal');
      openExportModal(target);
    };
  });

  body.querySelectorAll('[data-filter-hero]').forEach(btn => {
    btn.onclick = () => {
      const hero = btn.dataset.filterHero;
      closeModal('potgStatsModal');
      if (hero) {
        $('heroFilter').value = hero;
        renderHeroStatsBar();
        renderGallery();
        showToast(`已筛选英雄：${hero}`);
      }
    };
  });
  body.querySelectorAll('[data-filter-map]').forEach(btn => {
    btn.onclick = () => {
      const map = btn.dataset.filterMap;
      closeModal('potgStatsModal');
      if (map) {
        $('mapFilter').value = map;
        renderHeroStatsBar();
        renderGallery();
        showToast(`已筛选地图：${map}`);
      }
    };
  });

  const dupEl = $('dupScanResult');
  if (dupEl) {
    dupEl.innerHTML = '';
    dupEl.classList.add('hidden');
  }
  const dupBtn = $('btnScanDuplicates');
  if (dupBtn) {
    dupBtn.disabled = false;
    dupBtn.textContent = '🔍 检测重复视频';
  }
  $('potgStatsModal').classList.remove('hidden');
}

async function scanDuplicateVideos() {
  const container = $('dupScanResult');
  const btn = $('btnScanDuplicates');
  if (!container || !btn) return;
  const seq = ++state.dupScanReqSeq;
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '扫描中...';
  container.classList.remove('hidden');
  container.innerHTML = '<div class="hint-text">正在计算文件 SHA-256 哈希以精确检测重复视频...</div>';
  try {
    const data = await api('/api/videos/duplicates');
    if (seq !== state.dupScanReqSeq || $('potgStatsModal')?.classList.contains('hidden')) return;
    const totalScanned = Number(data?.totalScanned) || 0;
    const groupCount = Number(data?.duplicateGroupCount) || 0;
    const extraCount = Number(data?.extraFileCount) || 0;
    const wastedBytes = Number(data?.totalWastedBytes) || 0;
    const groups = Array.isArray(data?.groups) ? data.groups : [];

    if (groupCount === 0 || groups.length === 0) {
      container.innerHTML = `<div class="dup-scan-ok">扫描 ${escapeHtml(String(totalScanned))} 个视频，未发现完全重复的文件！</div>`;
      return;
    }

    const extraIds = [];
    const groupsHtml = groups.map((g, gi) => {
      const vids = Array.isArray(g.videos) ? g.videos : [];
      const rows = vids.map((v, vi) => {
        const isKeep = vi === 0;
        if (!isKeep && v.id) extraIds.push(v.id);
        const metaParts = [];
        if (v.hero) metaParts.push(v.hero);
        if (v.map) metaParts.push(v.map);
        if (v.sizeBytes) metaParts.push(formatBytes(v.sizeBytes));
        return `<div class="dup-item-row">
          <span class="${isKeep ? 'dup-badge-keep' : 'dup-badge-extra'}">${isKeep ? '保留' : '多余副本'}</span>
          <span class="dup-item-name" title="${escapeHtml(v.fileName || v.id || '')}">${escapeHtml(v.alias || v.fileName || v.id || '')}</span>
          <span class="dup-item-meta">${escapeHtml(metaParts.join(' · '))}</span>
        </div>`;
      }).join('');
      const shortHash = String(g.sha256 || '').slice(0, 10);
      return `<div class="dup-group-card">
        <div class="dup-group-head">
          <span>重复组 #${gi + 1}${shortHash ? ` · ${escapeHtml(shortHash)}` : ''}</span>
          <span>可释放 ${escapeHtml(formatBytes(Number(g.wastedBytes) || 0))}</span>
        </div>
        ${rows}
      </div>`;
    }).join('');

    container.innerHTML = `
      <div class="dup-scan-summary">
        <span>发现 <strong>${escapeHtml(String(groupCount))}</strong> 组共 <strong>${escapeHtml(String(extraCount))}</strong> 个多余副本，可释放 <strong>${escapeHtml(formatBytes(wastedBytes))}</strong></span>
        <button type="button" class="btn btn-sm btn-danger" data-action="clean-dup-extras">🗑 清理多余副本到回收站</button>
      </div>
      ${groupsHtml}
    `;

    const cleanBtn = container.querySelector('[data-action="clean-dup-extras"]');
    if (cleanBtn) {
      cleanBtn.onclick = async () => {
        if (!extraIds.length) return;
        if (!confirm(`确定将 ${extraIds.length} 个多余副本移入回收站吗？（每组将保留第 1 个副本）`)) return;
        cleanBtn.disabled = true;
        try {
          const result = await api('/api/videos/batch-delete', {
            method: 'POST',
            body: JSON.stringify({ ids: extraIds })
          });
          const failed = result.failed ? `，${result.failed} 个未移入` : '';
          showToast(`已将 ${result.deleted ?? 0} 个多余副本移入回收站${failed}`);
          await loadAll();
          await scanDuplicateVideos();
        } catch (err) {
          showToast(`清理失败：${err.message}`);
          cleanBtn.disabled = false;
        }
      };
    }
  } catch (err) {
    if (seq !== state.dupScanReqSeq || $('potgStatsModal')?.classList.contains('hidden')) return;
    container.innerHTML = `<div class="result-box err">检测失败：${escapeHtml(err.message)}</div>`;
  } finally {
    if (seq !== state.dupScanReqSeq || $('potgStatsModal')?.classList.contains('hidden')) return;
    btn.disabled = false;
    btn.textContent = origText;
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
  const statusEl = $('thumbCacheStatus');
  if (!statusEl) return;
  try {
    const info = await api('/api/cache/thumbs');
    const count = Number(info?.count) || 0;
    const totalBytes = Number(info?.totalBytes) || 0;
    statusEl.textContent = `共 ${count} 张缩略图 · 占用 ${formatBytes(totalBytes)}`;
  } catch {
    statusEl.textContent = '获取失败';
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
  const eDpi = dpi * sens;
  const cm360 = eDpi > 0 ? (138545.45 / eDpi).toFixed(1) : '-';
  $('memoEdpiBadge').textContent = `eDPI: ${Math.round(eDpi)} · 转圈距离: ${cm360} cm/360°`;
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
    state.cutReqSeq++;
    const p = $('videoPlayer');
    p.pause();
    p.removeAttribute('src');
    p.load();
  } else if (id === 'exportModal') {
    clearExportPreview('exportPreviewWrap', 'btnPreviewExported', '▶ 预览成品');
  } else if (id === 'concatModal') {
    clearExportPreview('concatPreviewWrap', 'btnPreviewConcat', '▶ 预览集锦');
  } else if (id === 'potgStatsModal') {
    state.dupScanReqSeq++;
  } else if (id === 'statsCompareModal') {
    statsState.compareReqSeq++;
  } else if (id === 'statsEncountersModal') {
    statsState.encountersReqSeq++;
  } else if (id === 'statsAnalyticsModal') {
    statsState.analyticsReqSeq++;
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
  heroSearch: '',
  heroRoleFilter: '',
  summaryQueueKey: '',
  matchResultFilter: 'all',
  matchRoleFilter: '',
  matchMapFilter: '',
  matchHeroQuery: '',
  matchNotedOnly: false,
  matchNotes: {},
  matchNotesLoaded: false,
  heroSortKey: 'games',
  heroSortDir: 'desc',
  expandedMatchIds: new Set(),
  matchDetailCache: new Map(),
  loadingDetailIds: new Set(),
  detailErrors: new Map(),
  detailMetricModes: new Map(),
  detailSorts: new Map(),
  bookmarks: [],
  compareReqSeq: 0,
  compareTarget: null,
  compareQueueKey: '',
  encounters: [],
  encountersReqSeq: 0,
  encountersFilter: 'all',
  encountersSearch: '',
  encountersLoading: false,
  analyticsReqSeq: 0,
  lastAnalyticsData: null,
  analyticsTab: 'overview',
  analyticsSearch: '',
  analyticsMapSort: { key: 'games', dir: 'desc' },
  analyticsHeroSort: { key: 'games', dir: 'desc' },
  potgLinkLoaded: false,
  loadingPlayer: false,
  playerReqSeq: 0,
  queryEpoch: 0,
  lastSelfMode: false,
  loadingRankBackfillIds: new Set(),
  friends: [],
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
  prefetching: false,
  prefetchStop: false,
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
  return (isPlayerPopupMode || state.activeModule === 'stats') && !document.hidden;
}

function switchModule(moduleName) {
  hidePotgContextMenu();
  const target = (isPlayerPopupMode || moduleName === 'stats') ? 'stats' : 'potg';
  state.activeModule = target;
  if (!isPlayerPopupMode) {
    try { localStorage.setItem(STATS_MODULE_STORAGE_KEY, target); } catch { /* ignore */ }
  }

  document.querySelectorAll('#moduleSwitcher .module-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.module === target);
  });
  $('potgWorkspace').classList.toggle('hidden', target !== 'potg');
  $('statsWorkspace').classList.toggle('hidden', target !== 'stats');

  if (target === 'stats') {
    $('statsQueryNotice').classList.add('hidden');
    if (!isPlayerPopupMode) {
      renderStatsHistory();
      loadDashenBookmarks();
      loadStatsMatchNotes();
      refreshStatsAuthStatus();
      syncStatsAutoRefresh();
      if (state.videos.length === 0 && !statsState.potgLinkLoaded) {
        statsState.potgLinkLoaded = true;
        api('/api/videos').then(res => {
          if (Array.isArray(res?.videos) && res.videos.length > 0) {
            state.videos = res.videos;
            if (statsState.matches.length > 0 && state.activeModule === 'stats') {
              renderStatsMatchList();
            }
          }
        }).catch(() => { /* silent background fetch */ });
      }
    }
  } else {
    statsState.prefetchStop = true;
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

function findBookmarkForPlayer(player) {
  if (!player) return null;
  const tok = String(player.customerToken || '').trim();
  const tagLower = String(player.battleTag || '').trim().toLowerCase();
  return (statsState.bookmarks || []).find(b => {
    const bTok = String(b.customerToken || '').trim();
    const bTag = String(b.battleTag || '').trim().toLowerCase();
    if (tok && bTok && tok === bTok) return true;
    if (tagLower && bTag && tagLower === bTag) return true;
    return false;
  }) || null;
}

function updateBookmarkPlayerButton() {
  const btn = $('btnStatsBookmarkPlayer');
  if (!btn) return;
  const p = statsState.profile;
  if (!p) {
    btn.textContent = '☆ 收藏玩家';
    btn.classList.remove('is-bookmarked');
    btn.disabled = true;
    return;
  }
  btn.disabled = false;
  const saved = Boolean(findBookmarkForPlayer(p));
  btn.textContent = saved ? '★ 已收藏' : '☆ 收藏玩家';
  btn.classList.toggle('is-bookmarked', saved);
}

function renderStatsBookmarks() {
  const bar = $('statsBookmarksBar');
  if (!bar) return;
  if (isPlayerPopupMode) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  const list = Array.isArray(statsState.bookmarks) ? statsState.bookmarks : [];
  if (!list.length) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `<span>已收藏玩家：</span>` + list.map(b => {
    const tag = String(b.battleTag || '').trim() || '未知玩家';
    const note = String(b.note || '').trim();
    const id = String(b.id || '');
    const tok = String(b.customerToken || '');
    return `
      <span class="stats-bookmark-chip" data-bm-tag="${escapeHtml(tag)}" data-bm-token="${escapeHtml(tok)}" title="${escapeHtml(note ? `${tag} · ${note}` : tag)}">
        <span>⭐ ${escapeHtml(tag)}</span>
        ${note ? `<span class="stats-bookmark-note">(${escapeHtml(note)})</span>` : ''}
        <button type="button" class="stats-bookmark-action cmp" data-bm-compare="1" title="与当前玩家并排对比">⚔</button>
        <button type="button" class="stats-bookmark-action pop" data-bm-pop="1" title="在独立窗口查看">↗</button>
        <button type="button" class="stats-bookmark-action del" data-bm-del-id="${escapeHtml(id)}" title="取消收藏">×</button>
      </span>`;
  }).join('');

  bar.querySelectorAll('.stats-bookmark-chip').forEach(chip => {
    chip.onclick = async (e) => {
      const delBtn = e.target.closest('.stats-bookmark-action.del');
      if (delBtn) {
        e.stopPropagation();
        const delId = delBtn.dataset.bmDelId;
        if (!delId) return;
        try {
          await dashenApi(`/api/dashen/bookmarks?id=${encodeURIComponent(delId)}`, { method: 'DELETE' });
          statsState.bookmarks = (statsState.bookmarks || []).filter(x => String(x.id) !== delId);
          renderStatsBookmarks();
          updateBookmarkPlayerButton();
          showToast('已取消收藏');
        } catch (err) {
          showToast(`取消收藏失败：${err.message}`);
        }
        return;
      }
      const tag = chip.dataset.bmTag || '';
      const safeTag = tag === '未知玩家' ? '' : tag;
      const tok = chip.dataset.bmToken || '';
      const cmpBtn = e.target.closest('.stats-bookmark-action.cmp');
      if (cmpBtn) {
        e.stopPropagation();
        openStatsCompareModal({ battleTag: safeTag, customerToken: tok, autoRun: !!statsState.profile });
        return;
      }
      const popBtn = e.target.closest('.stats-bookmark-action.pop');
      if (popBtn) {
        e.stopPropagation();
        openPlayerPopupOrNavigate(tok, tag);
        return;
      }
      if (!safeTag && !tok) return;
      $('statsBattleTagInput').value = safeTag;
      resetStatsQueryData(true);
      queryPlayerStats(1, { customerTokenOverride: tok, battleTagOverride: safeTag });
    };
  });
}

async function loadDashenBookmarks() {
  try {
    const res = await dashenApi('/api/dashen/bookmarks');
    statsState.bookmarks = Array.isArray(res) ? res : (Array.isArray(res?.bookmarks) ? res.bookmarks : []);
    renderStatsBookmarks();
    updateBookmarkPlayerButton();
  } catch {
    /* ignore bookmark load failures during offline/startup */
  }
}

async function toggleCurrentPlayerBookmark() {
  const p = statsState.profile;
  if (!p) {
    showToast('请先查询一位玩家');
    return;
  }
  const existing = findBookmarkForPlayer(p);
  if (existing) {
    try {
      await dashenApi(`/api/dashen/bookmarks?id=${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
      statsState.bookmarks = (statsState.bookmarks || []).filter(x => String(x.id) !== String(existing.id));
      renderStatsBookmarks();
      updateBookmarkPlayerButton();
      showToast('已取消收藏');
    } catch (err) {
      showToast(`取消收藏失败：${err.message}`);
    }
    return;
  }
  const note = window.prompt('备注，如：车队主奶 / 小号（可留空）', '');
  if (note === null) return;
  try {
    const res = await dashenApi('/api/dashen/bookmarks', {
      method: 'POST',
      body: JSON.stringify({
        battleTag: p.battleTag || statsState.battleTag || '',
        customerToken: p.customerToken || statsState.customerToken || '',
        bnetId: p.bnetId || '',
        note: String(note || '').trim()
      })
    });
    if (Array.isArray(res)) {
      statsState.bookmarks = res;
    } else if (Array.isArray(res?.bookmarks)) {
      statsState.bookmarks = res.bookmarks;
    } else if (res && res.id) {
      statsState.bookmarks = [res, ...(statsState.bookmarks || []).filter(x => String(x.id) !== String(res.id))];
    } else {
      await loadDashenBookmarks();
      showToast('已收藏该玩家');
      return;
    }
    renderStatsBookmarks();
    updateBookmarkPlayerButton();
    showToast('已收藏该玩家');
  } catch (err) {
    showToast(`收藏失败：${err.message}`);
  }
}

async function loadPopupEncounterBanner(bnetId, reqSeq) {
  const banner = $('statsPopupEncounterBanner');
  if (!banner) return;
  const cleanId = String(bnetId || '').trim();
  if (!isPlayerPopupMode || !cleanId) {
    banner.textContent = '';
    banner.classList.add('hidden');
    return;
  }
  try {
    const res = await dashenApi(`/api/dashen/encounters?bnetIds=${encodeURIComponent(cleanId)}`);
    if (reqSeq !== statsState.playerReqSeq) return;
    let enc = null;
    if (Array.isArray(res)) enc = res[0] || null;
    else if (Array.isArray(res?.encounters)) enc = res.encounters[0] || null;
    else if (res && typeof res === 'object') enc = res[cleanId] || res.encounter || null;
    const total = Number(enc?.totalMatches) || 0;
    if (!enc || total < 1) {
      banner.textContent = '';
      banner.classList.add('hidden');
      return;
    }
    const allyWins = Number(enc.allyWins) || 0;
    const allyLosses = Number(enc.allyLosses) || 0;
    const enemyWins = Number(enc.enemyWins) || 0;
    const enemyLosses = Number(enc.enemyLosses) || 0;
    const parts = [`本地对局相遇 ${total} 次`];
    if (allyWins > 0 || allyLosses > 0) parts.push(`同队 ${allyWins}胜${allyLosses}负`);
    if (enemyWins > 0 || enemyLosses > 0) parts.push(`对面 ${enemyWins}胜${enemyLosses}负`);
    const lastMap = String(enc.lastMapName || '').trim();
    if (lastMap) parts.push(`最近地图：${lastMap}`);
    banner.textContent = parts.join(' · ');
    banner.classList.remove('hidden');
  } catch {
    if (reqSeq === statsState.playerReqSeq) {
      banner.textContent = '';
      banner.classList.add('hidden');
    }
  }
}

function populateCompareQuickSelect() {
  const sel = $('compareQuickSelect');
  if (!sel) return;
  const selfTag = String(statsState.profile?.battleTag || statsState.battleTag || '').trim().toLowerCase();
  const seen = new Set();
  const opts = ['<option value="">快捷选择收藏/好友...</option>'];
  const addOpt = (tag, tok, label) => {
    const cleanTag = String(tag || '').trim();
    const key = cleanTag.toLowerCase();
    if (!cleanTag || key === selfTag || seen.has(key)) return;
    seen.add(key);
    opts.push(`<option value="${escapeHtml(cleanTag)}" data-tag="${escapeHtml(cleanTag)}" data-token="${escapeHtml(String(tok || ''))}">${escapeHtml(label)}</option>`);
  };
  for (const b of (statsState.bookmarks || [])) {
    const note = String(b.note || '').trim();
    addOpt(b.battleTag, b.customerToken, `⭐ ${b.battleTag}${note ? ` (${note})` : ''}`);
  }
  for (const f of (statsState.friends || [])) {
    addOpt(f.battleTag, f.customerToken, `好友 · ${f.battleTag}`);
  }
  sel.innerHTML = opts.join('');
}

const MATCH_NOTE_PRESET_TAGS = ['翻盘局', '精彩高光', '失误复盘', '阵容被克', '值得剪辑'];

function hasMatchNoteContent(noteObj) {
  if (!noteObj) return false;
  const text = String(noteObj.note || '').trim();
  const tags = Array.isArray(noteObj.tags) ? noteObj.tags.filter(t => String(t || '').trim()) : [];
  return text.length > 0 || tags.length > 0;
}

async function loadStatsMatchNotes(force = false) {
  if (statsState.matchNotesLoaded && !force) return;
  try {
    const res = await dashenApi('/api/dashen/match-notes');
    statsState.matchNotes = (res && res.notes && typeof res.notes === 'object') ? res.notes : {};
    statsState.matchNotesLoaded = true;
    if (statsState.matches.length && state.activeModule === 'stats') {
      renderStatsMatchList();
    }
  } catch {
    /* fail-silent on offline or older backend */
  }
}

function openStatsCompareModal(prefill = null) {
  if (!statsState.profile) {
    showToast('请先查询当前玩家战绩，再进行并排对比');
    return;
  }
  populateCompareQuickSelect();
  $('compareStatus').textContent = '';
  const preTag = prefill?.battleTag ? String(prefill.battleTag).trim() : '';
  const preTok = prefill?.customerToken ? String(prefill.customerToken).trim() : '';
  if (preTag || preTok) {
    $('compareTagInput').value = preTag;
    $('statsCompareModal').classList.remove('hidden');
    if (prefill?.autoRun) {
      runStatsCompare(preTok, preTag);
      return;
    }
  } else if (statsState.compareTarget) {
    renderStatsCompareBody(statsState.profile, statsState.compareTarget);
  } else {
    $('compareBody').innerHTML = '<div class="hint-text" style="padding:20px;text-align:center;">请选择收藏/好友或输入对方 BattleTag 开始对比。</div>';
  }
  $('statsCompareModal').classList.remove('hidden');
}

async function runStatsCompare(customerToken, battleTag) {
  const cleanTag = String(battleTag || '').trim();
  const cleanTok = String(customerToken || '').trim();
  if (!cleanTag && !cleanTok) return;
  const statusEl = $('compareStatus');
  const btn = $('btnRunCompare');
  const reqSeq = ++statsState.compareReqSeq;
  btn.disabled = true;
  statusEl.textContent = '正在加载对方战绩...';
  try {
    const params = getCurrentStatsQueryParams();
    const data = await dashenApi('/api/dashen/player', {
      method: 'POST',
      body: JSON.stringify({
        battleTag: cleanTag,
        customerToken: cleanTok,
        gameMode: params.gameMode,
        season: params.season,
        page: 1,
        refresh: false,
        self: false
      })
    });
    if (reqSeq !== statsState.compareReqSeq) return;
    statsState.compareTarget = data;
    statusEl.textContent = data.fromCache ? '已加载（本地缓存）' : '已加载';
    renderStatsCompareBody(statsState.profile, data);
  } catch (err) {
    if (reqSeq !== statsState.compareReqSeq) return;
    handleStatsRateLimitError(err);
    statusEl.textContent = `加载失败：${err.message}`;
    $('compareBody').innerHTML = `<div class="result-box err">对比战绩加载失败：${escapeHtml(err.message)}</div>`;
  } finally {
    if (reqSeq === statsState.compareReqSeq) btn.disabled = false;
  }
}

function renderStatsCompareBody(left, right) {
  const body = $('compareBody');
  if (!body || !left || !right) return;
  const headCard = (p) => {
    const avatar = safeImageUrl(p.iconUrl);
    const tag = p.battleTag || '-';
    const lvl = p.endorsementLevel || p.level;
    const gt = String(p.gameTimeText || '').trim();
    const gtLabel = gt ? (/小时|h|m|分|秒/i.test(gt) ? gt : `${gt}小时`) : '';
    const subParts = [];
    if (lvl !== null && lvl !== undefined && lvl !== '') subParts.push(`赞赏 Lv.${lvl}`);
    if (gtLabel) subParts.push(`时长 ${gtLabel}`);
    return `
      <div class="compare-player-card">
        ${avatar ? `<img class="stats-avatar" src="${escapeHtml(avatar)}" alt="" onerror="this.style.display='none'" />` : `<div class="stats-avatar-fallback">${escapeHtml(tag.slice(0, 2).toUpperCase())}</div>`}
        <div class="compare-player-meta">
          <div class="compare-player-tag">${escapeHtml(tag)}</div>
          <div class="compare-player-sub">${escapeHtml(subParts.join(' · ') || '国服玩家')}</div>
        </div>
      </div>`;
  };

  const roleRows = CANONICAL_COMP_ROLES.map(role => {
    const lr = matchCanonicalRole(left.roleRanks, role);
    const rr = matchCanonicalRole(right.roleRanks, role);
    const fmtRole = (r) => {
      if (!r || (!r.currentRank && !r.games && !r.wins && !r.losses)) return '-';
      const hasRank = r.isRanked !== false && r.currentRank;
      const rankHtml = hasRank ? renderRankBadge(r.currentRank, true) : '<span class="rank-badge tier-unranked">未定级</span>';
      const w = Number(r.wins) || 0;
      const l = Number(r.losses) || 0;
      const g = r.games != null ? Number(r.games) : (w + l);
      const wr = formatWinRate(r.winRate, w, l);
      const kda = Number(r.kda);
      const meta = [wr !== '-' ? `胜率 ${wr}` : '', Number.isFinite(kda) && kda > 0 ? `KDA ${kda.toFixed(2)}` : '', g > 0 ? `${g}场` : ''].filter(Boolean).join(' · ');
      return `<div>${rankHtml}</div>${meta ? `<div class="hint-text" style="margin-top:2px;">${escapeHtml(meta)}</div>` : ''}`;
    };
    return `<tr><td>${fmtRole(lr)}</td><td class="compare-metric-label">${escapeHtml(role.label)}</td><td>${fmtRole(rr)}</td></tr>`;
  }).join('');

  const qLabels = { preset: '预设职责', open: '开放职责', v6: '6v6' };
  const availQueues = ['preset', 'open', 'v6'].filter(k => left.queueSummaries?.[k] || right.queueSummaries?.[k]);
  let activeQ = statsState.compareQueueKey || statsState.summaryQueueKey || 'preset';
  if (availQueues.length && !availQueues.includes(activeQ)) activeQ = availQueues[0];
  statsState.compareQueueKey = activeQ;
  const lq = left.queueSummaries?.[activeQ] || null;
  const rq = right.queueSummaries?.[activeQ] || null;
  const queueSwitcherHtml = availQueues.length > 1
    ? `<div class="compare-queue-bar">
        <span class="hint-text">对比队列：</span>
        <div class="stats-mode-toggle" role="group" aria-label="对比队列切换">
          ${availQueues.map(k => `<button type="button" class="mode-seg-btn compare-queue-btn ${k === activeQ ? 'active' : ''}" data-compare-queue="${escapeHtml(k)}">${escapeHtml(qLabels[k] || k)}</button>`).join('')}
        </div>
      </div>`
    : '';
  const cmpRow = (label, lv, rv, fmt, lowerBetter = false) => {
    const ln = Number(lv);
    const rn = Number(rv);
    const lOk = Number.isFinite(ln) && ln > 0;
    const rOk = Number.isFinite(rn) && rn > 0;
    if (!lOk && !rOk) return '';
    let lCls = '';
    let rCls = '';
    if (lOk && rOk && Math.abs(ln - rn) > 1e-6) {
      const leftWins = lowerBetter ? ln < rn : ln > rn;
      lCls = leftWins ? ' class="compare-win"' : '';
      rCls = !leftWins ? ' class="compare-win"' : '';
    }
    return `<tr><td${lCls}>${escapeHtml(lOk ? fmt(ln) : '-')}</td><td class="compare-metric-label">${escapeHtml(label)}</td><td${rCls}>${escapeHtml(rOk ? fmt(rn) : '-')}</td></tr>`;
  };
  const lWr = lq ? normalizeWinRateNum(lq.winRate, lq.winSum, lq.lossSum, true) : null;
  const rWr = rq ? normalizeWinRateNum(rq.winRate, rq.winSum, rq.lossSum, true) : null;
  const queueRows = (lq || rq) ? [
    cmpRow('胜率', lWr, rWr, v => `${v.toFixed(1)}%`),
    cmpRow('场均消灭', lq?.aveKill, rq?.aveKill, v => v.toFixed(1)),
    cmpRow('场均死亡', lq?.aveDeath, rq?.aveDeath, v => v.toFixed(1), true),
    cmpRow('场均终结', lq?.aveFinalHit, rq?.aveFinalHit, v => v.toFixed(1)),
    cmpRow('场均伤害', lq?.aveHeroDamage, rq?.aveHeroDamage, v => formatNumber(v)),
    cmpRow('场均治疗', lq?.aveCure, rq?.aveCure, v => formatNumber(v)),
    cmpRow('场均抵挡', lq?.aveResistDamage, rq?.aveResistDamage, v => formatNumber(v))
  ].filter(Boolean).join('') : '';

  body.innerHTML = `
    <div class="compare-heads">${headCard(left)}<div class="compare-vs">VS</div>${headCard(right)}</div>
    <div>
      <div class="compare-section-title">四职责段位与 KDA 对比</div>
      <table class="compare-table">
        <thead><tr><th>${escapeHtml(left.battleTag || '当前玩家')}</th><th>职责</th><th>${escapeHtml(right.battleTag || '对比玩家')}</th></tr></thead>
        <tbody>${roleRows}</tbody>
      </table>
    </div>
    ${queueSwitcherHtml}
    ${queueRows ? `<div>
      <div class="compare-section-title">赛季场均数据对比（${escapeHtml(qLabels[activeQ] || '当前队列')} · 绿色为较优）</div>
      <table class="compare-table">
        <thead><tr><th>${escapeHtml(left.battleTag || '当前玩家')}</th><th>指标</th><th>${escapeHtml(right.battleTag || '对比玩家')}</th></tr></thead>
        <tbody>${queueRows}</tbody>
      </table>
    </div>` : '<div class="hint-text">双方当前队列暂无可对比的赛季场均汇总数据。</div>'}`;

  body.querySelectorAll('.compare-queue-btn').forEach(btn => {
    btn.onclick = () => {
      const qk = btn.dataset.compareQueue || '';
      if (!qk || qk === statsState.compareQueueKey) return;
      statsState.compareQueueKey = qk;
      renderStatsCompareBody(left, right);
    };
  });
}

function downloadCsvFile(filename, headers, rows) {
  const escapeCsvCell = (val) => {
    let s = val === null || val === undefined ? '' : String(val);
    if (/^[=+\-@\t\r]/.test(s) && !/^-\d+(\.\d+)?$/.test(s)) {
      s = `'${s}`;
    }
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map(r => r.map(escapeCsvCell).join(','))
  ];
  const csvContent = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getFilteredStatsMatches() {
  const matches = Array.isArray(statsState.matches) ? statsState.matches : [];
  const resFilter = statsState.matchResultFilter || 'all';
  const roleFilter = String(statsState.matchRoleFilter || '').trim();
  const mapFilter = String(statsState.matchMapFilter || '').trim();
  const heroQuery = String(statsState.matchHeroQuery || '').trim().toLowerCase();
  const roleAliases = {
    '重装': ['重装', '坦克', 'tank'],
    '输出': ['输出', '伤害', 'damage', 'dps'],
    '支援': ['支援', '辅助', 'support']
  };
  return matches.filter(m => {
    if (resFilter !== 'all' && classifyMatchResult(m) !== resFilter) return false;
    if (mapFilter && String(m.mapName || '').trim() !== mapFilter) return false;
    if (roleFilter) {
      const rName = String(m.roleName || '').toLowerCase();
      const targets = roleAliases[roleFilter] || [roleFilter.toLowerCase()];
      if (!targets.some(t => rName.includes(t))) return false;
    }
    if (heroQuery && !String(m.heroName || '').toLowerCase().includes(heroQuery)) return false;
    if (statsState.matchNotedOnly && !hasMatchNoteContent(statsState.matchNotes?.[String(m.matchId)])) return false;
    return true;
  });
}

function exportStatsMatchesCsv() {
  const filtered = getFilteredStatsMatches();
  if (!filtered.length) {
    showToast('当前没有可导出的对局记录');
    return;
  }
  const resultLabelMap = { win: '胜利', loss: '失败', draw: '平局' };
  const headers = ['时间', '结果', '地图', '模式', '英雄', '职责', '比分', '消灭', '死亡', '助攻', '伤害', '治疗', '抵挡'];
  const rows = filtered.map(m => {
    const resKey = classifyMatchResult(m);
    const hasScore = m.teamScore !== null && m.teamScore !== undefined && m.opponentScore !== null && m.opponentScore !== undefined;
    const score = hasScore ? `${m.teamScore}:${m.opponentScore}` : '';
    const modeText = [m.gameModeZh || m.gameMode || statsState.gameMode, m.instanceTypeZh].filter(Boolean).join(' / ');
    return [
      formatMatchTime(m.beginTs) || '',
      resultLabelMap[resKey] || m.resultText || resKey || '',
      m.mapName || '',
      modeText,
      m.heroName || '',
      m.roleName || '',
      score,
      m.kills ?? 0,
      m.deaths ?? 0,
      m.assists ?? 0,
      m.heroDamage ?? 0,
      m.healing ?? 0,
      m.resistDamage ?? 0
    ];
  });
  const tag = String(statsState.profile?.battleTag || 'player').replace(/[\\/:*?"<>|]/g, '_');
  const today = new Date().toISOString().slice(0, 10);
  downloadCsvFile(`OW_对局记录_${tag}_${today}.csv`, headers, rows);
  showToast(`已导出 ${rows.length} 条对局记录`);
}

function getFilteredSortedStatsHeroes() {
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
  const hasAnyInQueue = list.length > 0;
  const heroRoleFilter = String(statsState.heroRoleFilter || '').trim();
  const heroSearch = String(statsState.heroSearch || '').trim().toLowerCase();
  if (heroRoleFilter || heroSearch) {
    const heroRoleAliases = {
      '重装': ['重装', '坦克', 'tank'],
      '输出': ['输出', '伤害', 'damage', 'dps'],
      '支援': ['支援', '辅助', 'support']
    };
    list = list.filter(h => {
      if (heroRoleFilter) {
        const rName = String(h.roleName || '').toLowerCase();
        const targets = heroRoleAliases[heroRoleFilter] || [heroRoleFilter.toLowerCase()];
        if (!targets.some(t => rName.includes(t))) return false;
      }
      if (heroSearch && !String(h.heroName || '').toLowerCase().includes(heroSearch)) return false;
      return true;
    });
  }
  const sortKey = statsState.heroSortKey;
  const dir = statsState.heroSortDir === 'asc' ? 1 : -1;
  list.sort((a, b) => (getHeroSortValue(a, sortKey) - getHeroSortValue(b, sortKey)) * dir);
  return { list, hasAnyInQueue, qFilter };
}

function exportStatsHeroesCsv() {
  const { list } = getFilteredSortedStatsHeroes();
  if (!list.length) {
    showToast('当前没有可导出的英雄数据');
    return;
  }
  const metricMode = statsState.heroMetricMode || 'ave';
  const metricPrefix = metricMode === 'per10' ? '每10分' : (metricMode === 'total' ? '累计' : '场均');
  const fmtMetric = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return metricMode === 'total' ? Math.round(n) : Number(n.toFixed(1));
  };
  const headers = [
    '英雄', '职责', '场次', '胜率', '时长',
    `${metricPrefix}消灭`, `${metricPrefix}死亡`, `${metricPrefix}助攻`, `${metricPrefix}最后一击`,
    `${metricPrefix}伤害`, `${metricPrefix}治疗`, `${metricPrefix}抵挡`,
    '命中率', '暴击率'
  ];
  const rows = list.map(h => {
    const games = Number(h.games) || 0;
    const wins = Number(h.wins) || 0;
    const wrNum = normalizeWinRateNum(h.winRate, wins, Math.max(0, games - wins));
    const wrLabel = wrNum !== null ? `${wrNum.toFixed(1)}%` : '';
    return [
      h.heroName || '',
      h.roleName || '',
      games,
      wrLabel,
      formatPlayTimeHoursMin(h.playTimeSec),
      fmtMetric(h[resolveHeroMetricField('kills')] ?? h.kills),
      fmtMetric(h[resolveHeroMetricField('deaths')] ?? h.deaths),
      fmtMetric(h[resolveHeroMetricField('assists')] ?? h.assists),
      fmtMetric(h[resolveHeroMetricField('finalHits')] ?? h.finalHits),
      fmtMetric(h[resolveHeroMetricField('heroDamage')] ?? h.heroDamage),
      fmtMetric(h[resolveHeroMetricField('healing')] ?? h.healing),
      fmtMetric(h[resolveHeroMetricField('resistDamage')] ?? h.resistDamage),
      Number(h.weaponAccuracy) > 0 ? `${Number(h.weaponAccuracy).toFixed(1)}%` : '',
      Number(h.critAccuracy) > 0 ? `${Number(h.critAccuracy).toFixed(1)}%` : ''
    ];
  });
  const tag = String(statsState.profile?.battleTag || 'player').replace(/[\\/:*?"<>|]/g, '_');
  const today = new Date().toISOString().slice(0, 10);
  downloadCsvFile(`OW_英雄数据_${tag}_${metricPrefix}_${today}.csv`, headers, rows);
  showToast(`已导出 ${rows.length} 个英雄数据`);
}

async function openStatsEncountersModal() {
  const modal = $('statsEncountersModal');
  const statusEl = $('encountersStatus');
  const body = $('encountersBody');
  if (!modal || !body) return;
  modal.classList.remove('hidden');
  const seq = ++statsState.encountersReqSeq;
  statsState.encountersLoading = true;
  if (statusEl) statusEl.textContent = '读取中...';
  body.innerHTML = '<div class="hint-text" style="padding:20px;text-align:center;">正在从本地对局缓存统计常遇玩家...</div>';
  try {
    const res = await dashenApi('/api/dashen/encounters?minMatches=2&limit=50');
    if (seq !== statsState.encountersReqSeq || $('statsEncountersModal')?.classList.contains('hidden')) return;
    statsState.encounters = Array.isArray(res) ? res : (Array.isArray(res?.encounters) ? res.encounters : (Array.isArray(res?.items) ? res.items : []));
    renderStatsEncounters();
  } catch (err) {
    if (seq !== statsState.encountersReqSeq || $('statsEncountersModal')?.classList.contains('hidden')) return;
    if (statusEl) statusEl.textContent = '读取失败';
    body.innerHTML = `<div class="result-box err">读取历史相遇榜失败：${escapeHtml(err.message)}</div>`;
  } finally {
    if (seq === statsState.encountersReqSeq) statsState.encountersLoading = false;
  }
}

function renderStatsEncounters() {
  const body = $('encountersBody');
  const statusEl = $('encountersStatus');
  if (!body) return;
  const raw = Array.isArray(statsState.encounters) ? [...statsState.encounters] : [];
  const filter = statsState.encountersFilter || 'all';
  const search = String(statsState.encountersSearch || '').trim().toLowerCase();

  let list = raw.filter(item => {
    const allyM = Number(item.allyMatches ?? item.allyGames) || 0;
    const enemyM = Number(item.enemyMatches ?? item.enemyGames) || 0;
    if (filter === 'ally' && allyM <= 0) return false;
    if (filter === 'enemy' && enemyM <= 0) return false;
    if (search) {
      const tag = String(item.battleTag || '').toLowerCase();
      const mapName = String(item.lastMapName || '').toLowerCase();
      if (!tag.includes(search) && !mapName.includes(search)) return false;
    }
    return true;
  });

  const numOrZero = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  list.sort((a, b) => {
    const aTotal = numOrZero(a.totalMatches ?? ((numOrZero(a.allyMatches ?? a.allyGames)) + (numOrZero(a.enemyMatches ?? a.enemyGames))));
    const bTotal = numOrZero(b.totalMatches ?? ((numOrZero(b.allyMatches ?? b.allyGames)) + (numOrZero(b.enemyMatches ?? b.enemyGames))));
    const aAlly = numOrZero(a.allyMatches ?? a.allyGames);
    const bAlly = numOrZero(b.allyMatches ?? b.allyGames);
    const aAllyWr = numOrZero(a.allyWinRate);
    const bAllyWr = numOrZero(b.allyWinRate);
    const aEnemy = numOrZero(a.enemyMatches ?? a.enemyGames);
    const bEnemy = numOrZero(b.enemyMatches ?? b.enemyGames);
    if (filter === 'ally') {
      return (bAlly - aAlly) || (bAllyWr - aAllyWr) || (bTotal - aTotal);
    }
    if (filter === 'enemy') {
      return (bEnemy - aEnemy) || (bTotal - aTotal);
    }
    return (bTotal - aTotal) || (bAlly - aAlly);
  });

  if (statusEl) {
    statusEl.textContent = raw.length ? `共 ${list.length} / ${raw.length} 位常遇玩家` : '本地缓存暂无多次相遇记录';
  }

  if (!list.length) {
    body.innerHTML = `<div class="hint-text" style="padding:20px;text-align:center;">${raw.length ? '没有符合筛选条件的常遇玩家。' : '本地对局缓存中暂无相遇 2 次及以上的玩家。多展开几场对局详情后再来查看吧！'}</div>`;
    return;
  }

  const fmtRecord = (matches, wins, losses, wrRaw) => {
    const m = numOrZero(matches);
    if (m <= 0) return '<span class="hint-text">-</span>';
    const w = numOrZero(wins);
    const l = numOrZero(losses);
    const wrNum = normalizeWinRateNum(wrRaw, w, l);
    const wrStr = wrNum !== null ? ` (${wrNum.toFixed(1)}%)` : '';
    const cls = wrNum !== null ? (wrNum >= 55 ? 'enc-wr-good' : (wrNum < 45 ? 'enc-wr-bad' : '')) : '';
    return `<span class="${cls}">${escapeHtml(`${w}胜${l}负${wrStr}`)}</span>`;
  };

  body.innerHTML = `
    <table class="encounters-table">
      <thead>
        <tr>
          <th>玩家</th>
          <th>总相遇</th>
          <th>同队战绩</th>
          <th>对手战绩</th>
          <th>最近地图</th>
          <th>最近相遇时间</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        ${list.map(item => {
          const tag = String(item.battleTag || '').trim() || '未知玩家';
          const tok = String(item.customerToken || '').trim();
          const allyM = numOrZero(item.allyMatches ?? item.allyGames);
          const enemyM = numOrZero(item.enemyMatches ?? item.enemyGames);
          const totalM = numOrZero(item.totalMatches) || (allyM + enemyM);
          const lastMap = String(item.lastMapName || '').trim() || '-';
          const lastTs = item.lastMatchTs || item.lastSeenTs || 0;
          const timeText = lastTs ? (formatRelativeTime(lastTs) || formatMatchTime(lastTs)) : '-';
          const timeTitle = lastTs ? formatMatchTime(lastTs) : '';
          return `
            <tr>
              <td>
                <button type="button" class="enc-player-btn" data-enc-token="${escapeHtml(tok)}" data-enc-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>
              </td>
              <td><strong>${escapeHtml(String(totalM))}</strong> 次</td>
              <td>${fmtRecord(allyM, item.allyWins, item.allyLosses, item.allyWinRate)}</td>
              <td>${fmtRecord(enemyM, item.enemyWins, item.enemyLosses, item.enemyWinRate)}</td>
              <td>${escapeHtml(lastMap)}</td>
              <td title="${escapeHtml(timeTitle)}">${escapeHtml(timeText)}</td>
              <td><button type="button" class="btn btn-sm enc-compare-btn" data-enc-compare="1" data-enc-token="${escapeHtml(tok)}" data-enc-tag="${escapeHtml(tag)}" title="与当前玩家并排对比">⚔ 对比</button></td>
            </tr>`;
        }).join('')}
      </tbody>
    </table>`;

  body.querySelectorAll('.enc-player-btn').forEach(btn => {
    btn.onclick = () => {
      const tok = btn.dataset.encToken || '';
      const tag = btn.dataset.encTag || '';
      openPlayerPopupOrNavigate(tok, tag === '未知玩家' ? '' : tag);
    };
  });
  body.querySelectorAll('.enc-compare-btn').forEach(btn => {
    btn.onclick = () => {
      const tok = btn.dataset.encToken || '';
      const tag = btn.dataset.encTag || '';
      closeModal('statsEncountersModal');
      openStatsCompareModal({ battleTag: tag === '未知玩家' ? '' : tag, customerToken: tok, autoRun: !!statsState.profile });
    };
  });
}

function getFilteredAnalyticsNotes() {
  const notesObj = statsState.matchNotes || {};
  const q = String(statsState.analyticsSearch || '').trim().toLowerCase();
  const entries = Object.entries(notesObj)
    .map(([mid, item]) => ({
      matchId: String(item?.matchId || mid || '').trim(),
      note: String(item?.note || '').trim(),
      tags: Array.isArray(item?.tags) ? item.tags.map(t => String(t || '').trim()).filter(Boolean) : [],
      updatedAt: String(item?.updatedAt || '')
    }))
    .filter(item => item.matchId && (item.note.length > 0 || item.tags.length > 0));
  entries.sort((a, b) => {
    const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  if (!q) return entries;
  return entries.filter(item => {
    const hay = `${item.note} ${item.tags.join(' ')} ${item.matchId}`.toLowerCase();
    return hay.includes(q);
  });
}

function syncAnalyticsTabUi() {
  const tab = statsState.analyticsTab || 'overview';
  const noteCount = Object.entries(statsState.matchNotes || {})
    .filter(([, item]) => hasMatchNoteContent(item)).length;
  document.querySelectorAll('#analyticsTabToggle .analytics-tab-btn').forEach(btn => {
    const btnTab = btn.dataset.anaTab;
    btn.classList.toggle('active', btnTab === tab);
    if (btnTab === 'notes') {
      btn.textContent = `复盘笔记 (${noteCount})`;
    }
  });
  const searchEl = $('analyticsSearchInput');
  if (searchEl) {
    searchEl.classList.toggle('hidden', tab === 'overview');
    if (searchEl.value !== statsState.analyticsSearch) {
      searchEl.value = statsState.analyticsSearch;
    }
    searchEl.placeholder = tab === 'notes' ? '筛选笔记内容 / 标签...' : '筛选地图 / 英雄...';
  }
}

function formatAnalyticsNoteDate(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

function renderAnalyticsNotesHtml() {
  const allCount = Object.entries(statsState.matchNotes || {})
    .filter(([, item]) => hasMatchNoteContent(item)).length;
  if (!statsState.matchNotesLoaded) {
    return '<div class="hint-text" style="padding:20px;text-align:center;">正在读取复盘笔记...</div>';
  }
  if (allCount === 0) {
    return `<div class="empty-state" style="padding:28px 16px;">
      <div class="empty-title">暂无对局复盘笔记</div>
      <div class="empty-desc">在战绩页展开任意对局详情即可添加标签与复盘笔记。</div>
    </div>`;
  }
  const items = getFilteredAnalyticsNotes();
  if (!items.length) {
    return '<div class="hint-text" style="padding:20px;text-align:center;">没有匹配的复盘笔记</div>';
  }
  return `<div class="analytics-notes-list">${items.map(item => {
    const shortId = item.matchId.length > 14 ? `${item.matchId.slice(0, 8)}…${item.matchId.slice(-4)}` : item.matchId;
    const dateStr = formatAnalyticsNoteDate(item.updatedAt);
    const tagsHtml = item.tags.length
      ? `<div class="analytics-note-tags">${item.tags.map(t => `<span class="tag-pill">${escapeHtml(t)}</span>`).join('')}</div>`
      : '';
    return `
      <div class="analytics-note-card">
        <div class="analytics-note-head">
          <div class="analytics-note-meta">
            <span title="${escapeHtml(item.matchId)}">对局 ${escapeHtml(shortId)}</span>
            ${dateStr ? `<span>· ${escapeHtml(dateStr)}</span>` : ''}
          </div>
          <button type="button" class="btn btn-sm btn-danger" data-del-ana-note="${escapeHtml(item.matchId)}">删除</button>
        </div>
        ${tagsHtml}
        ${item.note ? `<div class="analytics-note-text">${escapeHtml(item.note)}</div>` : ''}
      </div>`;
  }).join('')}</div>`;
}

async function openStatsAnalyticsModal() {
  const modal = $('statsAnalyticsModal');
  const statusEl = $('analyticsStatus');
  const body = $('analyticsBody');
  if (!modal || !body) return;
  statsState.analyticsTab = 'overview';
  statsState.analyticsSearch = '';
  statsState.analyticsMapSort = { key: 'games', dir: 'desc' };
  statsState.analyticsHeroSort = { key: 'games', dir: 'desc' };
  syncAnalyticsTabUi();
  modal.classList.remove('hidden');
  const seq = ++statsState.analyticsReqSeq;
  if (statusEl) statusEl.textContent = '分析中...';
  body.innerHTML = '<div class="hint-text" style="padding:20px;text-align:center;">正在分析本地对局缓存...</div>';
  if (!statsState.matchNotesLoaded) {
    loadStatsMatchNotes().then(() => {
      syncAnalyticsTabUi();
      if (!modal.classList.contains('hidden') && statsState.analyticsTab === 'notes') {
        renderStatsAnalytics(statsState.lastAnalyticsData || {});
      }
    });
  }
  try {
    const data = await dashenApi('/api/dashen/local-analytics');
    if (seq !== statsState.analyticsReqSeq || modal.classList.contains('hidden')) return;
    renderStatsAnalytics(data || {});
  } catch (err) {
    if (seq !== statsState.analyticsReqSeq || modal.classList.contains('hidden')) return;
    if (statusEl) statusEl.textContent = '读取失败';
    body.innerHTML = `<div class="result-box err">本地深度分析失败：${escapeHtml(err.message)}</div>`;
  }
}

function renderAnalyticsBarsHtml(items) {
  if (!Array.isArray(items) || !items.length) {
    return '<div class="hint-text" style="padding:8px 0;">暂无数据</div>';
  }
  return items.map(item => {
    const games = Number(item.games) || 0;
    const wins = Number(item.wins) || 0;
    const losses = Number(item.losses) || 0;
    const draws = Number(item.draws) || 0;
    const wr = Number.isFinite(Number(item.winRate)) ? Number(item.winRate) : 0;
    const clamped = Math.max(0, Math.min(100, wr));
    const wrCls = wr >= 55 ? 'good' : (wr < 45 ? 'bad' : 'neutral');
    const wlText = draws > 0 ? `${wins}胜 ${losses}负 ${draws}平` : `${wins}胜 ${losses}负`;
    return `
      <div class="analytics-bar-row">
        <div class="analytics-bar-label">
          <span>${escapeHtml(item.label || item.key || '-')}</span>
          <span class="hint-text">${escapeHtml(wlText)}（${escapeHtml(String(games))}场）</span>
        </div>
        <div class="analytics-bar-track">
          <div class="analytics-bar-fill ${wrCls}" style="width:${clamped.toFixed(1)}%"></div>
        </div>
        <div class="analytics-bar-pct ${wrCls}">${escapeHtml(wr.toFixed(1))}%</div>
      </div>`;
  }).join('');
}

function renderAnalyticsTableHtml(title, rows, kind) {
  if (!Array.isArray(rows) || !rows.length) return '';
  const isHero = kind === 'hero';
  const tableKind = isHero ? 'hero' : 'map';
  const sortState = (isHero ? statsState.analyticsHeroSort : statsState.analyticsMapSort) || { key: 'games', dir: 'desc' };
  const sortKey = sortState.key || 'games';
  const sortDir = sortState.dir === 'asc' ? 'asc' : 'desc';
  const dirMul = sortDir === 'asc' ? 1 : -1;
  const sortedRows = [...rows].sort((a, b) => {
    const av = Number(a?.[sortKey]);
    const bv = Number(b?.[sortKey]);
    const aNum = Number.isFinite(av) ? av : 0;
    const bNum = Number.isFinite(bv) ? bv : 0;
    return (aNum - bNum) * dirMul;
  });
  const sortTh = (key, label) => {
    const active = sortKey === key;
    const arrow = active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
    return `<th class="sortable-th${active ? ' active-sort' : ''}" data-ana-sort-table="${tableKind}" data-ana-sort-key="${key}">${escapeHtml(label)}${arrow}</th>`;
  };
  return `
    <div class="analytics-section">
      <div class="analytics-section-title">${escapeHtml(title)}</div>
      <div class="analytics-table-wrap">
        <table class="analytics-table">
          <thead>
            <tr>
              <th>${isHero ? '英雄' : '地图'}</th>
              ${isHero ? '<th>职责</th>' : ''}
              ${sortTh('games', '场次')}
              <th>胜-负</th>
              ${sortTh('winRate', '胜率')}
              ${sortTh('avgKills', '场均击杀')}
              ${sortTh('avgDeaths', '场均死亡')}
              ${sortTh('avgDamage', '场均伤害')}
              ${sortTh('avgHealing', '场均治疗')}
            </tr>
          </thead>
          <tbody>
            ${sortedRows.map(r => {
              const wr = Number.isFinite(Number(r.winRate)) ? Number(r.winRate) : 0;
              const wrCls = wr >= 55 ? 'enc-wr-good' : (wr < 45 ? 'enc-wr-bad' : '');
              const draws = Number(r.draws) || 0;
              const wl = draws > 0 ? `${r.wins ?? 0}-${r.losses ?? 0}-${draws}` : `${r.wins ?? 0}-${r.losses ?? 0}`;
              const avgK = Number.isFinite(Number(r.avgKills)) ? Number(r.avgKills).toFixed(1) : '0.0';
              const avgD = Number.isFinite(Number(r.avgDeaths)) ? Number(r.avgDeaths).toFixed(1) : '0.0';
              const mapBestHero = (!isHero && r.subLabel)
                ? `<span class="analytics-map-best-hero">主力: ${escapeHtml(r.subLabel)}</span>`
                : '';
              return `
                <tr>
                  <td><strong>${escapeHtml(r.label || r.key || '-')}</strong>${mapBestHero}</td>
                  ${isHero ? `<td>${escapeHtml(r.subLabel || '-')}</td>` : ''}
                  <td>${escapeHtml(String(r.games ?? 0))}</td>
                  <td>${escapeHtml(wl)}</td>
                  <td class="${wrCls}">${escapeHtml(wr.toFixed(1))}%</td>
                  <td>${escapeHtml(avgK)}</td>
                  <td>${escapeHtml(avgD)}</td>
                  <td>${escapeHtml(formatNumber(Math.round(Number(r.avgDamage) || 0)))}</td>
                  <td>${escapeHtml(formatNumber(Math.round(Number(r.avgHealing) || 0)))}</td>
                </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderAnalyticsTrendHtml(trend) {
  if (!Array.isArray(trend) || trend.length < 2) return '';
  const W = 640;
  const H = 150;
  const padL = 42;
  const padR = 16;
  const padT = 16;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const deltas = trend.map(item => Number.isFinite(Number(item?.netDelta)) ? Number(item.netDelta) : 0);
  let minVal = Math.min(0, ...deltas);
  let maxVal = Math.max(0, ...deltas);
  if (minVal === maxVal) {
    minVal -= 1;
    maxVal += 1;
  }
  const span = maxVal - minVal;
  const xAt = (i) => padL + (i / (trend.length - 1)) * plotW;
  const yAt = (val) => padT + ((maxVal - val) / span) * plotH;
  const yZero = yAt(0);
  const polyPoints = trend.map((item, i) => {
    const val = deltas[i];
    return `${xAt(i).toFixed(1)},${yAt(val).toFixed(1)}`;
  }).join(' ');
  const nodes = trend.map((item, i) => {
    const val = deltas[i];
    const cx = xAt(i).toFixed(1);
    const cy = yAt(val).toFixed(1);
    const res = String(item?.result || '').toLowerCase();
    const fill = res === 'win' ? '#4cd964' : (res === 'loss' ? '#ff5b5b' : '#9aa4b8');
    const resLabel = res === 'win' ? '胜' : (res === 'loss' ? '负' : '平');
    const kills = Number(item?.kills) || 0;
    const deaths = Number(item?.deaths) || 0;
    const assists = Number(item?.assists) || 0;
    const netText = `${val >= 0 ? '+' : ''}${val}`;
    const titleText = `${item?.mapName || '未知地图'} · ${item?.heroName || '-'} · ${resLabel} · ${kills}/${deaths}/${assists} (净胜 ${netText})`;
    return `<circle cx="${cx}" cy="${cy}" r="3.6" fill="${fill}" stroke="#0f141e" stroke-width="1"><title>${escapeHtml(titleText)}</title></circle>`;
  }).join('');
  const maxLabel = maxVal > 0 ? `+${maxVal}` : String(maxVal);
  const minLabel = minVal > 0 ? `+${minVal}` : String(minVal);
  return `
    <div class="analytics-section analytics-trend-box">
      <div class="analytics-section-title">近 ${escapeHtml(String(trend.length))} 局胜负净值走势（胜 +1 / 负 -1）</div>
      <svg class="analytics-trend-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="胜负净值走势图">
        <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="rgba(148,163,184,0.16)" stroke-width="1" />
        <line x1="${padL}" y1="${yZero.toFixed(1)}" x2="${W - padR}" y2="${yZero.toFixed(1)}" stroke="rgba(148,163,184,0.5)" stroke-width="1" stroke-dasharray="4 4" />
        <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="rgba(148,163,184,0.16)" stroke-width="1" />
        <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" font-size="10" fill="#94a3b8">${escapeHtml(maxLabel)}</text>
        <text x="${padL - 6}" y="${(yZero + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#cbd5e1">0</text>
        <text x="${padL - 6}" y="${H - padB + 4}" text-anchor="end" font-size="10" fill="#94a3b8">${escapeHtml(minLabel)}</text>
        <text x="${padL}" y="${H - 5}" text-anchor="start" font-size="10" fill="#64748b">较早</text>
        <text x="${W - padR}" y="${H - 5}" text-anchor="end" font-size="10" fill="#64748b">最新</text>
        <polyline fill="none" stroke="#f99e1a" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${polyPoints}" />
        ${nodes}
      </svg>
    </div>`;
}

function exportStatsAnalyticsCsv() {
  const data = statsState.lastAnalyticsData;
  const maps = Array.isArray(data?.maps) ? data.maps : [];
  const heroes = Array.isArray(data?.heroes) ? data.heroes : [];
  if (!data || (!maps.length && !heroes.length)) {
    showToast('暂无可导出的本地分析数据');
    return;
  }
  const headers = ['类型', '名称', '职责', '场次', '胜', '负', '平', '胜率(%)', '场均击杀', '场均死亡', '场均伤害', '场均治疗'];
  const buildRow = (kind, r) => [
    kind,
    r.label || r.key || '',
    kind === '英雄' ? (r.subLabel || '') : '',
    r.games ?? 0,
    r.wins ?? 0,
    r.losses ?? 0,
    r.draws ?? 0,
    Number.isFinite(Number(r.winRate)) ? Number(r.winRate).toFixed(1) : '0.0',
    Number.isFinite(Number(r.avgKills)) ? Number(r.avgKills).toFixed(1) : '0.0',
    Number.isFinite(Number(r.avgDeaths)) ? Number(r.avgDeaths).toFixed(1) : '0.0',
    Math.round(Number(r.avgDamage) || 0),
    Math.round(Number(r.avgHealing) || 0)
  ];
  const rows = [
    ...maps.map(r => buildRow('地图', r)),
    ...heroes.map(r => buildRow('英雄', r))
  ];
  const today = new Date().toISOString().slice(0, 10);
  downloadCsvFile(`ow_local_analytics_${today}.csv`, headers, rows);
  showToast(`已导出 ${rows.length} 条本地分析记录`);
}

function renderStatsAnalytics(data) {
  statsState.lastAnalyticsData = data || null;
  syncAnalyticsTabUi();
  const statusEl = $('analyticsStatus');
  const body = $('analyticsBody');
  if (!body) return;
  const tab = statsState.analyticsTab || 'overview';
  const totalCached = Number(data?.totalCachedMatches) || 0;
  const selfMatches = Number(data?.selfMatches) || 0;
  const wins = Number(data?.wins) || 0;
  const losses = Number(data?.losses) || 0;
  const draws = Number(data?.draws) || 0;
  const winRate = Number.isFinite(Number(data?.winRate)) ? Number(data.winRate) : 0;
  const banEnabled = Number(data?.banEnabledMatches) || 0;
  if (statusEl) {
    statusEl.textContent = `已扫描本地缓存 ${totalCached} 场 · 归属当前账号 ${selfMatches} 场`;
  }
  if (tab === 'notes') {
    body.innerHTML = renderAnalyticsNotesHtml();
    body.querySelectorAll('[data-del-ana-note]').forEach(btn => {
      btn.onclick = async () => {
        const mid = btn.dataset.delAnaNote;
        if (!mid) return;
        btn.disabled = true;
        try {
          await dashenApi(`/api/dashen/match-notes?matchId=${encodeURIComponent(mid)}`, { method: 'DELETE' });
          delete statsState.matchNotes[mid];
          showToast('已删除复盘笔记');
          syncAnalyticsTabUi();
          renderStatsAnalytics(statsState.lastAnalyticsData || {});
          if (statsState.matches.length && state.activeModule === 'stats') {
            renderStatsMatchList();
          }
        } catch (err) {
          btn.disabled = false;
          showToast(`删除笔记失败：${err.message}`);
        }
      };
    });
    return;
  }
  if (selfMatches === 0) {
    body.innerHTML = `<div class="empty-state" style="padding:28px 16px;">
      <div class="empty-title">暂无属于当前账号的本地对局缓存</div>
      <div class="empty-desc">${escapeHtml(data?.notice || '在战绩页展开任意对局详情后会自动沉淀到本地缓存，0 网络请求即可离线分析。')}</div>
    </div>`;
    return;
  }
  if (tab === 'tables') {
    const q = String(statsState.analyticsSearch || '').trim().toLowerCase();
    const filterRows = (rows) => {
      const list = Array.isArray(rows) ? rows : [];
      if (!q) return list;
      return list.filter(r => `${r.label || ''} ${r.subLabel || ''} ${r.key || ''}`.toLowerCase().includes(q));
    };
    const mapsHtml = renderAnalyticsTableHtml('地图胜率榜', filterRows(data?.maps), 'map');
    const heroesHtml = renderAnalyticsTableHtml('常用英雄胜率榜', filterRows(data?.heroes), 'hero');
    body.innerHTML = (mapsHtml || heroesHtml)
      ? `${mapsHtml}${heroesHtml}`
      : '<div class="hint-text" style="padding:20px;text-align:center;">没有匹配的地图或英雄数据</div>';
    return;
  }
  const noticeHtml = data?.notice ? `<div class="result-box info" style="margin-bottom:10px;">${escapeHtml(data.notice)}</div>` : '';
  const topBans = Array.isArray(data?.topBannedHeroes) ? data.topBannedHeroes : [];
  const bansHtml = topBans.length > 0
    ? `<div class="analytics-section">
        <div class="analytics-section-title">高频禁用英雄榜 (Ban 榜 · 基于 ${escapeHtml(String(banEnabled))} 场含禁选对局)</div>
        <div class="analytics-ban-grid">
          ${topBans.map(b => {
            const rate = Number.isFinite(Number(b.banRate)) ? Number(b.banRate) : 0;
            return `<div class="analytics-ban-chip">
              <div class="analytics-ban-head">
                <strong>${escapeHtml(b.heroName || '-')}</strong>
                ${b.roleName ? `<span class="tag-pill">${escapeHtml(b.roleName)}</span>` : ''}
              </div>
              <div class="analytics-ban-meta">${escapeHtml(String(b.totalBans ?? 0))} 次 · ${escapeHtml(rate.toFixed(1))}%</div>
            </div>`;
          }).join('')}
        </div>
      </div>`
    : '';
  const records = Array.isArray(data?.records) ? data.records : [];
  const recordsHtml = records.length > 0
    ? `<div class="analytics-section">
        <div class="analytics-section-title">个人本地纪录墙（来自已缓存实战对局）</div>
        <div class="analytics-records-grid">
          ${records.map(r => {
            const resText = r.result === 'win' ? '胜' : (r.result === 'loss' ? '负' : (r.result === 'draw' ? '平' : ''));
            const ts = Number(r.beginTs) || 0;
            let dateStr = '';
            if (ts > 0) {
              const dt = new Date(ts > 1e12 ? ts : ts * 1000);
              if (!Number.isNaN(dt.getTime())) {
                dateStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
              }
            }
            const metaParts = [r.heroName, r.mapName, resText, dateStr].filter(Boolean);
            return `<div class="analytics-record-card">
              <div class="analytics-record-title">${escapeHtml(r.title || '-')}</div>
              <div class="analytics-record-val">${escapeHtml(r.valueText || String(r.numericValue ?? '-'))}</div>
              <div class="analytics-record-meta">${escapeHtml(metaParts.join(' · '))}</div>
            </div>`;
          }).join('')}
        </div>
      </div>`
    : '';
  const wrCls = winRate >= 55 ? 'good' : (winRate < 45 ? 'bad' : '');
  const wlLabel = draws > 0 ? `${wins}-${losses}-${draws}` : `${wins}-${losses}`;
  body.innerHTML = `
    ${noticeHtml}
    <div class="analytics-kpi-grid">
      <div class="analytics-kpi-card">
        <div class="analytics-kpi-label">个人已缓存对局</div>
        <div class="analytics-kpi-val">${escapeHtml(String(selfMatches))}</div>
      </div>
      <div class="analytics-kpi-card">
        <div class="analytics-kpi-label">胜 - 负${draws > 0 ? ' - 平' : ''}</div>
        <div class="analytics-kpi-val">${escapeHtml(wlLabel)}</div>
      </div>
      <div class="analytics-kpi-card">
        <div class="analytics-kpi-label">综合胜率</div>
        <div class="analytics-kpi-val ${wrCls}">${escapeHtml(winRate.toFixed(1))}%</div>
      </div>
      <div class="analytics-kpi-card">
        <div class="analytics-kpi-label">含禁选对局数</div>
        <div class="analytics-kpi-val">${escapeHtml(String(banEnabled))}</div>
      </div>
    </div>
    ${renderAnalyticsTrendHtml(data?.recentTrend)}
    ${recordsHtml}
    <div class="analytics-two-col">
      <div class="analytics-section">
        <div class="analytics-section-title">开黑人数胜率</div>
        <div class="analytics-bars">${renderAnalyticsBarsHtml(data?.partySizes)}</div>
      </div>
      <div class="analytics-section">
        <div class="analytics-section-title">活跃时段胜率</div>
        <div class="analytics-bars">${renderAnalyticsBarsHtml(data?.timeBuckets)}</div>
      </div>
    </div>
    ${bansHtml}
  `;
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

  const authBox = document.querySelector('.stats-auth-box');
  if (authBox) {
    authBox.classList.toggle('is-authorized', Boolean(auth.authorized));
  }
  const friendsSec = $('statsFriendsSection');
  if (friendsSec) {
    friendsSec.classList.toggle('hidden', isPlayerPopupMode || !auth.authorized);
  }
  const quickActions = $('statsEmptyQuickActions');
  if (quickActions) {
    quickActions.classList.toggle('hidden', isPlayerPopupMode || !auth.authorized);
  }
  if (!auth.authorized) {
    statsState.friends = [];
    statsState.friendsLoaded = false;
    statsState.reportLoaded = false;
    statsState.reportData = null;
    if (!isPlayerPopupMode) renderStatsFriends();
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
    if (!isPlayerPopupMode && auth.authorized && isStatsWorkspaceActive() && !statsState.friendsLoaded && !auth.blocked403 && !(auth.cooldownRemainingSec > 0)) {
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
  if (clearProfile) statsState.prefetchStop = true;
  statsState.compareReqSeq++;
  statsState.encountersReqSeq++;
  statsState.analyticsReqSeq++;
  statsState.compareTarget = null;
  statsState.compareQueueKey = '';
  statsState.page = 1;
  statsState.hasMore = false;
  statsState.matches = [];
  statsState.heroStats = [];
  statsState.expandedMatchIds.clear();
  statsState.matchDetailCache.clear();
  statsState.loadingDetailIds.clear();
  statsState.loadingRankBackfillIds.clear();
  statsState.detailErrors.clear();
  statsState.detailMetricModes.clear();
  statsState.detailSorts.clear();
  statsState.matchResultFilter = 'all';
  statsState.matchRoleFilter = '';
  statsState.matchMapFilter = '';
  statsState.matchHeroQuery = '';
  statsState.matchNotedOnly = false;
  if (clearProfile) {
    statsState.profile = null;
    statsState.lastAnalyticsData = null;
    statsState.customerToken = '';
    statsState.battleTag = '';
    statsState.lastQueryKey = '';
    statsState.lastSelfMode = false;
    statsState.summaryQueueKey = '';
    statsState.heroSearch = '';
    statsState.heroRoleFilter = '';
    if ($('statsHeroSearch')) $('statsHeroSearch').value = '';
    if ($('statsHeroRoleFilter')) $('statsHeroRoleFilter').value = '';
  }
  document.querySelectorAll('#statsMatchResultToggle .stats-res-filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.resFilter === 'all');
  });
  if ($('statsMatchRoleFilter')) $('statsMatchRoleFilter').value = '';
  if ($('statsMatchMapFilter')) $('statsMatchMapFilter').value = '';
  if ($('statsMatchHeroSearch')) $('statsMatchHeroSearch').value = '';
  if ($('statsMatchNotedOnly')) $('statsMatchNotedOnly').checked = false;
  const overviewNoticeEl = $('statsOverviewNotice');
  if (overviewNoticeEl) {
    overviewNoticeEl.textContent = '';
    overviewNoticeEl.classList.add('hidden');
  }
  const popupEncEl = $('statsPopupEncounterBanner');
  if (popupEncEl) {
    popupEncEl.textContent = '';
    popupEncEl.classList.add('hidden');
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

function formatSeasonTag(season) {
  const s = String(season ?? '').trim();
  if (!s) return '';
  return /^s/i.test(s) ? s.toUpperCase() : `S${s}`;
}

function updatePopupBackButton() {
  const wrap = $('statsPopupBackWrap');
  if (wrap) {
    wrap.classList.toggle('hidden', !isPlayerPopupMode || popupHistory.length === 0);
  }
}

function applyPopupWindowTarget(target, { pushHistory = false } = {}) {
  if (!target || typeof target !== 'object') return;
  if (!popupReady) {
    pendingPopupTarget = target;
    return;
  }
  const tok = String(target.customerToken || '').trim();
  const tag = String(target.battleTag || '').trim();
  if (!tok && !tag) return;

  if (pushHistory && (statsState.customerToken || statsState.battleTag)) {
    const sameTok = tok && statsState.customerToken && tok === statsState.customerToken;
    const sameTag = tag && statsState.battleTag && tag.toLowerCase() === statsState.battleTag.toLowerCase();
    if (!sameTok && !sameTag) {
      popupHistory.push({
        customerToken: statsState.customerToken || '',
        battleTag: statsState.battleTag || '',
        gameMode: statsState.gameMode || 'sport',
        season: $('statsSeasonSelect')?.value || ''
      });
      if (popupHistory.length > 20) popupHistory.shift();
    }
  }
  updatePopupBackButton();

  if (target.gameMode) {
    setStatsGameMode(target.gameMode);
  }
  if (target.season !== undefined && target.season !== null) {
    const sel = $('statsSeasonSelect');
    const sVal = String(target.season).trim();
    if (sel) {
      sel.value = sVal && [...sel.options].some(o => o.value === sVal) ? sVal : '';
    }
  }
  $('statsBattleTagInput').value = tag;
  resetStatsQueryData(true);
  setStatsSubTab('matches');
  document.title = tag ? `战绩查看 · ${tag}` : '守望先锋小助手 · 玩家战绩';
  queryPlayerStats(1, {
    append: false,
    customerTokenOverride: tok,
    battleTagOverride: tag
  });
}

window.__openPlayerWindowTarget = function (target) {
  applyPopupWindowTarget(target, { pushHistory: false });
};

async function openPlayerPopupOrNavigate(customerToken, battleTag, { fromPopupNav = true } = {}) {
  const tag = String(battleTag || '').trim();
  const tok = String(customerToken || '').trim();
  if (!tok && !tag) {
    showToast('该玩家缺少可用的查询标识');
    return;
  }
  if (isPlayerPopupMode) {
    applyPopupWindowTarget({
      customerToken: tok,
      battleTag: tag,
      gameMode: statsState.gameMode,
      season: $('statsSeasonSelect')?.value || ''
    }, { pushHistory: fromPopupNav });
    return;
  }
  try {
    await dashenApi('/api/dashen/open-player-window', {
      method: 'POST',
      body: JSON.stringify({
        customerToken: tok,
        battleTag: tag,
        gameMode: statsState.gameMode || 'sport',
        season: $('statsSeasonSelect')?.value || ''
      })
    });
    showToast(`已在独立窗口打开 ${tag || '该玩家'}`);
  } catch (err) {
    if (err?.status === 404 || err?.status === 405 || err?.status === 501) {
      queryDashenPlayer(tok, tag);
    } else {
      showToast(`打开独立窗口失败：${err.message}`);
    }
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
  if (statsState.activeSubtab === 'report') {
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
  return openPlayerPopupOrNavigate(customerToken, battleTag);
}

async function toggleFriendBookmark(tag, tok, btn) {
  const cleanTag = tag === '-' ? '' : String(tag || '').trim();
  const cleanTok = String(tok || '').trim();
  if (!cleanTag && !cleanTok) return;
  if (btn) btn.disabled = true;
  try {
    const existing = findBookmarkForPlayer({ battleTag: cleanTag, customerToken: cleanTok });
    if (existing) {
      await dashenApi(`/api/dashen/bookmarks?id=${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
      statsState.bookmarks = (statsState.bookmarks || []).filter(x => String(x.id) !== String(existing.id));
      renderStatsBookmarks();
      updateBookmarkPlayerButton();
      renderStatsFriends();
      showToast('已取消收藏');
      return;
    }
    const res = await dashenApi('/api/dashen/bookmarks', {
      method: 'POST',
      body: JSON.stringify({
        battleTag: cleanTag,
        customerToken: cleanTok,
        note: ''
      })
    });
    if (res?.bookmark && res.bookmark.id) {
      const saved = res.bookmark;
      statsState.bookmarks = [saved, ...(statsState.bookmarks || []).filter(x => String(x.id) !== String(saved.id))];
    } else if (Array.isArray(res)) {
      statsState.bookmarks = res;
    } else if (Array.isArray(res?.bookmarks)) {
      statsState.bookmarks = res.bookmarks;
    } else if (res && res.id) {
      statsState.bookmarks = [res, ...(statsState.bookmarks || []).filter(x => String(x.id) !== String(res.id))];
    } else {
      await loadDashenBookmarks();
    }
    renderStatsBookmarks();
    updateBookmarkPlayerButton();
    renderStatsFriends();
    showToast('已收藏该好友');
  } catch (err) {
    showToast(`操作收藏失败：${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderStatsFriends() {
  const countEl = $('statsFriendsCount');
  const bodyEl = $('statsFriendsBody');
  const toggleBtn = $('btnStatsToggleFriends');
  const gridEl = $('statsFriendsGrid');
  if (!gridEl) return;

  if (bodyEl) bodyEl.classList.toggle('hidden', Boolean(statsState.friendsCollapsed));
  if (toggleBtn) toggleBtn.textContent = statsState.friendsCollapsed ? '展开' : '收起';

  const allFriends = Array.isArray(statsState.friends) ? statsState.friends : [];
  const searchQuery = String($('statsFriendsSearch')?.value ?? statsState.friendsSearch ?? '').trim().toLowerCase();
  const filteredFriends = searchQuery
    ? allFriends.filter(f => {
      const hay = `${f.battleTag || ''} ${f.name || ''} ${f.nickName || ''}`.toLowerCase();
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
    const rankHtml = (f.isRanked && f.rankText) ? renderRankBadge(f.rankText, true) : '';
    const initials = tag.slice(0, 2).toUpperCase();
    const isBookmarked = Boolean(findBookmarkForPlayer({ battleTag: tag === '-' ? '' : tag, customerToken: token }));
    return `
      <div role="button" tabindex="0" class="stats-friend-card" data-customer-token="${escapeHtml(token)}" data-battle-tag="${escapeHtml(tag)}" title="点击直接查询 ${escapeHtml(tag)} 战绩">
        <div class="stats-friend-avatar-wrap">
          ${iconUrl ? `<img class="stats-friend-avatar" src="${escapeHtml(iconUrl)}" alt="${escapeHtml(tag)}" onerror="this.classList.add('hidden');this.nextElementSibling?.classList.remove('hidden');" />` : ''}
          <div class="stats-friend-avatar-fallback ${iconUrl ? 'hidden' : ''}">${escapeHtml(initials)}</div>
        </div>
        <div class="stats-friend-info">
          <div class="stats-friend-tag">${escapeHtml(tag)}</div>
          <div class="stats-friend-meta">
            ${rankHtml}
            <span>${escapeHtml(String(Number.isFinite(games) ? games : 0))} 场</span>
            <span>胜率 ${escapeHtml(wrText)}</span>
          </div>
        </div>
        <div class="stats-friend-quick-actions">
          <button type="button" class="stats-friend-mini-btn" data-friend-compare="1" data-friend-tag="${escapeHtml(tag)}" data-friend-token="${escapeHtml(token)}" title="与该好友并排对比战绩">⚔</button>
          <button type="button" class="stats-friend-mini-btn ${isBookmarked ? 'active' : ''}" data-friend-bookmark="1" data-friend-tag="${escapeHtml(tag)}" data-friend-token="${escapeHtml(token)}" title="${isBookmarked ? '取消收藏' : '收藏该好友'}">${isBookmarked ? '★' : '☆'}</button>
        </div>
      </div>`;
  }).join('');

  if (!gridEl.dataset.delegatedBound) {
    gridEl.dataset.delegatedBound = '1';
    gridEl.addEventListener('click', (e) => {
      const compareBtn = e.target.closest('[data-friend-compare]');
      if (compareBtn) {
        e.stopPropagation();
        const tag = compareBtn.dataset.friendTag || '';
        const tok = compareBtn.dataset.friendToken || '';
        openStatsCompareModal({ battleTag: tag === '-' ? '' : tag, customerToken: tok, autoRun: true });
        return;
      }
      const bookmarkBtn = e.target.closest('[data-friend-bookmark]');
      if (bookmarkBtn) {
        e.stopPropagation();
        const tag = bookmarkBtn.dataset.friendTag || '';
        const tok = bookmarkBtn.dataset.friendToken || '';
        toggleFriendBookmark(tag, tok, bookmarkBtn);
        return;
      }
      const card = e.target.closest('.stats-friend-card');
      if (card) {
        const tok = card.dataset.customerToken || '';
        const tag = card.dataset.battleTag || '';
        queryDashenPlayer(tok, tag === '-' ? '' : tag);
      }
    });
    gridEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('.stats-friend-mini-btn')) return;
      const card = e.target.closest('.stats-friend-card');
      if (card) {
        e.preventDefault();
        const tok = card.dataset.customerToken || '';
        const tag = card.dataset.battleTag || '';
        queryDashenPlayer(tok, tag === '-' ? '' : tag);
      }
    });
  }
}

async function loadStatsFriends(force = false) {
  if (isPlayerPopupMode) return;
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
    statsState.friends = friends;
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

    if (reqId !== statsState.playerReqSeq || (!isPlayerPopupMode && !statsState.auth?.authorized)) return;

    const inputChanged = params.queryKey !== getCurrentStatsQueryParams().queryKey;
    if (silent && inputChanged) return;
    statsState.battleTag = data.battleTag || battleTag;
    if (isPlayerPopupMode) {
      document.title = statsState.battleTag ? `战绩查看 · ${statsState.battleTag}` : '守望先锋小助手 · 玩家战绩';
    }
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
    statsState.customerToken = data.customerToken || customerToken || '';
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

    if (!silent && !isPlayerPopupMode && statsState.battleTag) {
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
  const validTabs = isPlayerPopupMode ? ['matches', 'heroes'] : ['matches', 'heroes', 'report'];
  const target = validTabs.includes(tab) ? tab : 'matches';
  statsState.activeSubtab = target;
  document.querySelectorAll('#statsSubTabs .stats-subtab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.subtab === target);
  });
  $('statsMatchesPane').classList.toggle('hidden', target !== 'matches');
  $('statsHeroesPane').classList.toggle('hidden', target !== 'heroes');
  $('statsReportPane')?.classList.toggle('hidden', target !== 'report');
  $('statsMatchCountHint').classList.toggle('hidden', target !== 'matches');

  if (target === 'report' && !isPlayerPopupMode) {
    if (!statsState.auth?.authorized) {
      renderStatsShareReport();
    } else if (!statsState.reportLoaded) {
      loadDashenShareReport(false);
    } else {
      renderStatsShareReport();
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

function formatServerDelta(val, serverAvg, lowerIsBetter = false) {
  const v = Number(val);
  const s = Number(serverAvg);
  if (!Number.isFinite(v) || !Number.isFinite(s) || s <= 0) return '';
  const pct = ((v - s) / s) * 100;
  if (!Number.isFinite(pct)) return '';
  const rounded = Math.round(pct);
  const label = `${rounded >= 0 ? '+' : ''}${rounded}%`;
  const isPositive = lowerIsBetter ? pct <= 0 : pct >= 0;
  const cls = rounded === 0 ? '' : (isPositive ? 'pos' : 'neg');
  return `<span class="stats-kpi-delta ${cls}" title="对比全服均值 ${escapeHtml(s.toFixed(1))}">${escapeHtml(label)}</span>`;
}

function getAvailableQueueSummaries(p) {
  const raw = p?.queueSummaries;
  if (!raw || typeof raw !== 'object') return [];
  const order = [
    { key: 'preset', label: '预设职责' },
    { key: 'open', label: '开放职责' },
    { key: 'v6', label: '6v6' }
  ];
  const entries = [];
  for (const item of order) {
    const s = raw[item.key];
    if (s && Number(s.matchSum) > 0) {
      entries.push({ key: item.key, label: item.label, data: s });
    }
  }
  return entries;
}

function renderStatsQueueSummary() {
  const bar = $('statsQueueSummaryBar');
  if (!bar) return;
  const p = statsState.profile;
  const queues = getAvailableQueueSummaries(p);
  if (!queues.length) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }

  let active = queues.find(q => q.key === statsState.summaryQueueKey);
  if (!active) {
    active = queues.find(q => q.key === 'preset') || queues[0];
    statsState.summaryQueueKey = active.key;
  }

  const s = active.data;
  const matchSum = Number(s.matchSum) || 0;
  const winSum = Number(s.winSum) || 0;
  const lossSum = Number(s.lossSum) || 0;
  const wrVal = normalizeWinRateNum(s.winRate, winSum, lossSum, true);
  const wrText = wrVal !== null ? `${wrVal.toFixed(1)}%` : '-';

  const kpis = [
    {
      label: '总场次',
      value: formatNumber(matchSum),
      sub: `${winSum}胜 ${lossSum}负`,
      delta: '',
      cls: ''
    },
    {
      label: '胜率',
      value: wrText,
      sub: '',
      delta: '',
      cls: 'accent'
    },
    {
      label: '场均消灭',
      value: (Number(s.aveKill) || 0).toFixed(1),
      sub: '',
      delta: formatServerDelta(s.aveKill, s.serverKill, false),
      cls: ''
    },
    {
      label: '场均助攻',
      value: (Number(s.aveAssist) || 0).toFixed(1),
      sub: '',
      delta: '',
      cls: ''
    },
    {
      label: '场均死亡',
      value: (Number(s.aveDeath) || 0).toFixed(1),
      sub: '',
      delta: formatServerDelta(s.aveDeath, s.serverDeath, true),
      cls: ''
    }
  ];

  if (Number(s.aveFinalHit) > 0) {
    kpis.push({
      label: '场均终结',
      value: Number(s.aveFinalHit).toFixed(1),
      sub: '',
      delta: '',
      cls: ''
    });
  }
  kpis.push({
    label: '场均伤害',
    value: formatNumber(s.aveHeroDamage),
    sub: '',
    delta: formatServerDelta(s.aveHeroDamage, s.serverDamage, false),
    cls: 'cyan'
  });
  if (Number(s.aveCure) > 0) {
    kpis.push({
      label: '场均治疗',
      value: formatNumber(s.aveCure),
      sub: '',
      delta: formatServerDelta(s.aveCure, s.serverCure, false),
      cls: ''
    });
  }
  if (Number(s.aveResistDamage) > 0) {
    kpis.push({
      label: '场均抵挡',
      value: formatNumber(s.aveResistDamage),
      sub: '',
      delta: formatServerDelta(s.aveResistDamage, s.serverResistDamage, false),
      cls: ''
    });
  }

  const tabsHtml = queues.map(q =>
    `<button type="button" class="mode-seg-btn stats-summary-q-btn ${q.key === active.key ? 'active' : ''}" data-summary-queue="${escapeHtml(q.key)}">${escapeHtml(q.label)}</button>`
  ).join('');

  bar.innerHTML = `
    <div class="stats-queue-summary-head">
      <span class="stats-queue-summary-title">赛季队列场均概览</span>
      <div class="stats-mode-toggle" role="group" aria-label="赛季概览队列切换">${tabsHtml}</div>
    </div>
    <div class="stats-summary-kpi-grid">
      ${kpis.map(k => `
        <div class="stats-summary-kpi">
          <span class="stats-summary-kpi-label">${escapeHtml(k.label)}</span>
          <div class="stats-summary-kpi-val-row">
            <span class="stats-summary-kpi-val ${k.cls}">${escapeHtml(k.value)}</span>
            ${k.delta}
          </div>
          ${k.sub ? `<span class="stats-summary-kpi-sub">${escapeHtml(k.sub)}</span>` : ''}
        </div>`).join('')}
    </div>`;
  bar.classList.remove('hidden');

  bar.querySelectorAll('.stats-summary-q-btn').forEach(btn => {
    btn.onclick = () => {
      const next = btn.dataset.summaryQueue || '';
      if (!next || next === statsState.summaryQueueKey) return;
      statsState.summaryQueueKey = next;
      renderStatsQueueSummary();
    };
  });
}

function renderStatsResults() {
  const p = statsState.profile;
  const overviewNoticeEl = $('statsOverviewNotice');
  if (!p) {
    if (overviewNoticeEl) {
      overviewNoticeEl.textContent = '';
      overviewNoticeEl.classList.add('hidden');
    }
    $('statsProfileSection').classList.add('hidden');
    $('statsQueueSummaryBar')?.classList.add('hidden');
    $('statsRecentAnalyticsBar')?.classList.add('hidden');
    $('statsPopupEncounterBanner')?.classList.add('hidden');
    updateBookmarkPlayerButton();
    $('statsEmptyPlaceholder').classList.remove('hidden');
    const canBrowseSubtabs = !isPlayerPopupMode && Boolean(statsState.auth?.authorized);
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
  const titleIconUrl = safeImageUrl(p.titleIconUrl);
  if (p.title || titleIconUrl) {
    titleEl.innerHTML = `${titleIconUrl ? `<img class="stats-title-icon" src="${escapeHtml(titleIconUrl)}" alt="" onerror="this.style.display='none'" />` : ''}${p.title ? escapeHtml(p.title) : ''}`;
    titleEl.classList.remove('hidden');
  } else {
    titleEl.textContent = '';
    titleEl.classList.add('hidden');
  }

  const levelEl = $('statsPlayerLevel');
  const levelVal = p.endorsementLevel || p.level;
  if (levelVal !== null && levelVal !== undefined && levelVal !== '') {
    levelEl.textContent = `赞赏 Lv.${levelVal}`;
    levelEl.classList.remove('hidden');
  } else {
    levelEl.classList.add('hidden');
  }

  const honorEl = $('statsPlayerHonor');
  if (honorEl) {
    const honorParts = [];
    const honorComment = String(p.honorComment || '').trim();
    const honorRecv = Number(p.honorReceived) || 0;
    const honorSent = Number(p.honorSent) || 0;
    if (honorComment) honorParts.push(`信誉 ${honorComment}`);
    if (honorRecv > 0) honorParts.push(`获赞 ${honorRecv}`);
    if (honorSent > 0) honorParts.push(`送赞 ${honorSent}`);
    if (honorParts.length) {
      honorEl.textContent = honorParts.join(' · ');
      honorEl.classList.remove('hidden');
    } else {
      honorEl.textContent = '';
      honorEl.classList.add('hidden');
    }
  }

  const timeEl = $('statsPlayerGameTime');
  const gt = String(p.gameTimeText || '').trim();
  if (gt) {
    const gtDisplay = /小时|h|m|分|秒/i.test(gt) ? gt : `${gt}小时`;
    timeEl.textContent = `游戏时长 ${gtDisplay}`;
    timeEl.classList.remove('hidden');
  } else {
    timeEl.classList.add('hidden');
  }

  const modeLabel = statsState.gameMode === 'leisure' ? '快速游戏' : '竞技比赛';
  const seasonSel = $('statsSeasonSelect');
  const seasonLabel = seasonSel?.selectedOptions?.[0]?.textContent || (p.season ? `赛季 ${p.season}` : '当前赛季');
  $('statsModeSeasonBadge').textContent = `${modeLabel} · ${seasonLabel}`;
  $('statsCacheBadge').classList.toggle('hidden', !p.fromCache);
  updateBookmarkPlayerButton();
  if (isPlayerPopupMode && p.bnetId) {
    loadPopupEncounterBanner(p.bnetId, statsState.playerReqSeq);
  } else {
    const popupEncEl = $('statsPopupEncounterBanner');
    if (popupEncEl) {
      popupEncEl.textContent = '';
      popupEncEl.classList.add('hidden');
    }
  }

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

  const fallbackNoteEl = $('statsRoleFallbackNote');
  if (fallbackNoteEl) {
    const fbSeason = String(p.rankFallbackSeason || '').trim();
    if (fbSeason && !isLeisure) {
      const cleanSeason = fbSeason.replace(/^s/i, '');
      fallbackNoteEl.textContent = `当前赛季暂无排位定级，以下为最近排位记录（第 ${cleanSeason} 赛季）`;
      fallbackNoteEl.classList.remove('hidden');
    } else {
      fallbackNoteEl.textContent = '';
      fallbackNoteEl.classList.add('hidden');
    }
  }

  const ranks = Array.isArray(p.roleRanks) ? p.roleRanks : [];
  $('statsRoleRanksGrid').innerHTML = CANONICAL_COMP_ROLES.map(role => {
    const r = matchCanonicalRole(ranks, role);
    const hasRank = Boolean(r && r.isRanked !== false && r.currentRank);
    const curRankText = hasRank ? r.currentRank : '未定级';
    const seasonTag = hasRank && r?.rankSeason ? formatSeasonTag(r.rankSeason) : '';
    const peakText = r?.peakRank || '-';
    const w = Number(r?.wins) || 0;
    const l = Number(r?.losses) || 0;
    const g = r?.games != null ? Number(r.games) : (w + l);
    const wrText = formatWinRate(r?.winRate, w, l);
    const kdaNum = Number(r?.kda);
    const maxStreak = Number(r?.maxWinStreak);
    const coreCnt = Number(r?.coreCount);
    const coreLabel = String(r?.coreLabel || '').trim();
    const aveKill = Number(r?.aveKill) || 0;
    const aveDeath = Number(r?.aveDeath) || 0;
    const aveFinalHit = Number(r?.aveFinalHit) || 0;
    const avgParts = [];
    if (aveKill > 0 || aveDeath > 0 || aveFinalHit > 0) {
      if (aveKill > 0 || aveDeath > 0) {
        avgParts.push(`${aveKill.toFixed(1)}杀 / ${aveDeath.toFixed(1)}死`);
      }
      if (aveFinalHit > 0) {
        avgParts.push(`${aveFinalHit.toFixed(1)}终结`);
      }
    }
    const freqHeroes = Array.isArray(r?.frequentHeroNames)
      ? r.frequentHeroNames.map(x => String(x || '').trim()).filter(Boolean).slice(0, 4)
      : [];
    return `
      <div class="stats-role-card ${role.cls}">
        <div class="stats-role-head">
          <span class="stats-role-badge">${escapeHtml(role.label)}</span>
          ${Number.isFinite(kdaNum) && kdaNum > 0 ? `<span class="stats-role-kda">KDA ${escapeHtml(kdaNum.toFixed(2))}</span>` : ''}
          <span class="stats-role-winrate">胜率 ${escapeHtml(wrText)}</span>
        </div>
        <div class="stats-role-cur ${hasRank ? '' : 'unranked'}">
          <span>${escapeHtml(curRankText)}</span>
          ${seasonTag ? `<span class="stats-rank-season-tag">${escapeHtml(seasonTag)}</span>` : ''}
        </div>
        <div class="stats-role-meta">
          <span>最高：<strong>${escapeHtml(peakText)}</strong></span>
          <span>${escapeHtml(String(g))} 场 (${escapeHtml(String(w))}W / ${escapeHtml(String(l))}L)</span>
          ${Number.isFinite(maxStreak) && maxStreak > 0 ? `<span>最高连胜 <strong>${escapeHtml(String(maxStreak))}</strong></span>` : ''}
          ${coreLabel && Number.isFinite(coreCnt) && coreCnt > 0 ? `<span>${escapeHtml(coreLabel)} <strong>${escapeHtml(formatNumber(coreCnt))}</strong></span>` : ''}
        </div>
        ${avgParts.length ? `<div class="stats-role-avg">场均 ${escapeHtml(avgParts.join(' · '))}</div>` : ''}
        ${freqHeroes.length ? `<div class="stats-role-heroes">常用：${freqHeroes.map(h => `<span class="stats-role-hero-chip">${escapeHtml(h)}</span>`).join('')}</div>` : ''}
      </div>`;
  }).join('');

  renderStatsQueueSummary();

  $('statsSubtabMatchCount').textContent = String(matches.length);
  $('statsSubtabHeroCount').textContent = String(statsState.heroStats.length);

  renderStatsMatchList();
  renderStatsHeroTable();
  setStatsSubTab(statsState.activeSubtab);
}

const PARTY_CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥'];

function groupPlayersByParty(players) {
  const list = Array.isArray(players) ? players : [];
  const partyMap = new Map();
  const solos = [];
  for (const pl of list) {
    const pg = Number(pl?.partyGroup) || 0;
    if (pg > 0) {
      if (!partyMap.has(pg)) partyMap.set(pg, []);
      partyMap.get(pg).push(pl);
    } else {
      solos.push(pl);
    }
  }
  const orderedGroups = [...partyMap.entries()].sort((a, b) => a[0] - b[0]);
  const rows = [];
  let displayGroupIdx = 0;
  for (const [, members] of orderedGroups) {
    if (members.length >= 2) {
      const circle = PARTY_CIRCLED_NUMS[displayGroupIdx] || `#${displayGroupIdx + 1}`;
      const colorIdx = (displayGroupIdx % 4) + 1;
      displayGroupIdx++;
      const labelRowIdx = members.length === 2 ? 0 : Math.floor((members.length - 1) / 2);
      members.forEach((pl, i) => {
        const posCls = i === 0 ? 'party-pos-top' : (i === members.length - 1 ? 'party-pos-bot' : 'party-pos-mid');
        rows.push({
          pl,
          partyMeta: {
            colorIdx,
            posCls,
            size: members.length,
            label: i === labelRowIdx ? `${circle} ${members.length}排` : ''
          }
        });
      });
    } else {
      for (const pl of members) {
        rows.push({ pl, partyMeta: null });
      }
    }
  }
  for (const pl of solos) {
    rows.push({ pl, partyMeta: null });
  }
  return rows;
}

function describeTeamParty(players) {
  const list = Array.isArray(players) ? players : [];
  if (!list.length) return { text: '', hasParty: false };
  const partyCounts = new Map();
  let solos = 0;
  for (const pl of list) {
    const pg = Number(pl?.partyGroup) || 0;
    if (pg > 0) {
      partyCounts.set(pg, (partyCounts.get(pg) || 0) + 1);
    } else {
      solos++;
    }
  }
  const sizes = [];
  for (const cnt of partyCounts.values()) {
    if (cnt >= 2) sizes.push(cnt);
    else solos += cnt;
  }
  sizes.sort((a, b) => b - a);
  const hasParty = sizes.length > 0;
  const parts = sizes.map(sz => `${sz}排`);
  if (solos > 0) parts.push(`${solos}单排`);
  return { text: parts.join('+'), hasParty };
}

function buildPartyCompositionSummary(allies, enemies) {
  const a = describeTeamParty(allies);
  const e = describeTeamParty(enemies);
  if (!a.hasParty && !e.hasParty) return '';
  const left = a.text ? `我方 ${a.text}` : '';
  const right = e.text ? `敌方 ${e.text}` : '';
  return [left, right].filter(Boolean).join(' vs ');
}

function sumTeamField(players, field) {
  return (Array.isArray(players) ? players : []).reduce((acc, pl) => acc + (Number(pl?.[field]) || 0), 0);
}

function buildTeamTotalsCompareHtml(allies, enemies, isPer10 = false) {
  const defs = [
    { key: 'kills', label: '总消灭' },
    { key: 'deaths', label: '总死亡' },
    { key: 'heroDamage', label: '总输出' },
    { key: 'healing', label: '总治疗' },
    { key: 'resistDamage', label: '总抵挡' },
    { key: 'damageTaken', label: '总承伤' },
    { key: 'healingTaken', label: '总受疗' }
  ];
  const rows = [];
  for (const d of defs) {
    const a = sumTeamField(allies, d.key);
    const e = sumTeamField(enemies, d.key);
    if (a <= 0 && e <= 0) continue;
    const total = a + e;
    const aPct = total > 0 ? Math.max(2, (a / total) * 100) : 0;
    const ePct = total > 0 ? Math.max(2, (e / total) * 100) : 0;
    rows.push(`
      <div class="stats-team-compare-row">
        <span class="stats-tc-num ally">${escapeHtml(formatNumber(a))}</span>
        <div class="stats-tc-bar ally"><span class="stats-tc-fill ally" style="width:${aPct.toFixed(1)}%"></span></div>
        <span class="stats-tc-label">${escapeHtml(d.label)}</span>
        <div class="stats-tc-bar enemy"><span class="stats-tc-fill enemy" style="width:${ePct.toFixed(1)}%"></span></div>
        <span class="stats-tc-num enemy">${escapeHtml(formatNumber(e))}</span>
      </div>`);
  }
  if (!rows.length) return '';
  const suffix = isPer10 ? '（本局总量）' : '';
  return `
    <div class="stats-team-compare">
      <div class="stats-team-compare-head">
        <span class="ally">友方合计${suffix}</span>
        <span class="enemy">敌方合计${suffix}</span>
      </div>
      ${rows.join('')}
    </div>`;
}

async function copyMatchSummaryToClipboard(matchId) {
  const id = String(matchId);
  const m = statsState.matches.find(x => String(x.matchId) === id);
  const mode = m?.gameMode || statsState.gameMode;
  const cacheKey = `${statsState.customerToken || 'self'}|${id}|${mode}`;
  const d = statsState.matchDetailCache.get(cacheKey);
  if (!d) {
    showToast('当前对局详情尚未加载完成');
    return;
  }
  const hasScore = d.teamScore !== null && d.teamScore !== undefined && d.opponentScore !== null && d.opponentScore !== undefined;
  const modeDisplay = d.gameModeZh || d.gameMode || mode;
  const lines = [
    `【守望先锋战绩摘要】${d.mapName || m?.mapName || '未知地图'} · ${modeDisplay}`,
    `结果：${d.resultText || m?.resultText || '-'}${hasScore ? ` (${d.teamScore}:${d.opponentScore})` : ''}${Number(d.durationSec) > 0 ? ` · 时长 ${formatDurationSec(d.durationSec)}` : ''}`
  ];
  const partyText = buildPartyCompositionSummary(d.allies, d.enemies);
  if (partyText) lines.push(`组排：${partyText}`);
  const fmtTeam = (title, list) => {
    lines.push(`\n${title}:`);
    for (const pl of (Array.isArray(list) ? list : [])) {
      const name = `${pl.battleTag || '-'}${pl.isSelf ? '(我)' : ''}`;
      const hero = pl.heroName || '-';
      const kad = `${pl.kills ?? 0}/${pl.assists ?? 0}/${pl.deaths ?? 0}`;
      lines.push(`- ${name} [${hero}] K/A/D ${kad} | 输出 ${formatNumber(pl.heroDamage ?? 0)} | 治疗 ${formatNumber(pl.healing ?? 0)} | 承伤 ${formatNumber(pl.damageTaken ?? 0)} | 受疗 ${formatNumber(pl.healingTaken ?? 0)}`);
    }
  };
  fmtTeam('友方队伍', d.allies);
  fmtTeam('敌方队伍', d.enemies);
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    showToast('已复制本局战绩摘要');
  } catch (err) {
    showToast(`复制失败：${err.message || '剪贴板不可用'}`);
  }
}

function renderTeamTableHtml(title, cls, players, opts = {}) {
  const matchId = String(opts.matchId || '');
  const durationSec = Number(opts.durationSec) || 0;
  const isPer10 = opts.metricMode === 'per10' && durationSec >= 60;
  const scaleFactor = isPer10 ? (600 / durationSec) : 1;
  const sortState = opts.sortState && opts.sortState.key ? opts.sortState : null;
  const sortKey = sortState ? sortState.key : '';
  const sortDir = sortState ? (sortState.dir === 'asc' ? 'asc' : 'desc') : 'desc';

  const fmtCount = (raw) => {
    const v = (Number(raw) || 0) * scaleFactor;
    return isPer10 ? v.toFixed(1) : String(Number(raw) || 0);
  };
  const fmtBig = (raw) => {
    const v = (Number(raw) || 0) * scaleFactor;
    return formatNumber(isPer10 ? Math.round(v) : (Number(raw) || 0));
  };

  const teamDmgTotal = sumTeamField(players, 'heroDamage');
  const teamHealTotal = sumTeamField(players, 'healing');
  const teamTakenTotal = sumTeamField(players, 'damageTaken');
  const shareCell = (val, total, isMax, barCls) => {
    const rawN = Number(val) || 0;
    const pct = total > 0 && rawN > 0 ? (rawN / total) * 100 : 0;
    const clsAttr = isMax ? 'stats-val-max stats-share-cell' : 'stats-share-cell';
    const titleParts = [];
    if (isMax) titleParts.push('全场最高');
    if (pct > 0) titleParts.push(`占全队 ${pct.toFixed(1)}%`);
    const titleAttr = titleParts.length ? ` title="${escapeHtml(titleParts.join(' · '))}"` : '';
    const barHtml = pct > 0
      ? `<span class="stats-share-bar"><span class="stats-share-fill ${barCls}" style="width:${Math.min(100, pct).toFixed(1)}%"></span></span>`
      : '';
    return `<td class="${clsAttr}"${titleAttr}>${escapeHtml(fmtBig(rawN))}${barHtml}</td>`;
  };

  let grouped;
  if (sortKey) {
    const dirNum = sortDir === 'asc' ? 1 : -1;
    const sorted = [...(Array.isArray(players) ? players : [])].sort((a, b) => {
      const av = Number(a?.[sortKey]) || 0;
      const bv = Number(b?.[sortKey]) || 0;
      return (av - bv) * dirNum;
    });
    grouped = sorted.map(pl => ({ pl, partyMeta: null }));
  } else {
    grouped = groupPlayersByParty(players);
  }

  const rows = grouped.length
    ? grouped.map(({ pl, partyMeta }) => {
      const partyCellHtml = partyMeta
        ? `<div class="stats-party-connector party-${partyMeta.colorIdx} ${partyMeta.posCls}" title="${partyMeta.size}人开黑">
             ${partyMeta.label ? `<span class="stats-party-label">${escapeHtml(partyMeta.label)}</span>` : ''}
           </div>`
        : '<span class="stats-party-solo">·</span>';
      const tagText = pl.battleTag || '-';
      const tokenAttr = pl.customerToken ? ` data-customer-token="${escapeHtml(pl.customerToken)}"` : '';
      const tagAttr = pl.battleTag ? ` data-battle-tag="${escapeHtml(pl.battleTag)}"` : '';
      const playerTitle = isPlayerPopupMode ? '点击在当前窗口查看该玩家战绩' : '点击在独立窗口查看该玩家战绩';
      const endorsedCnt = Number(pl.endorsedCount) || 0;
      const endorseHtml = endorsedCnt > 0
        ? `<span class="stats-endorse-badge" title="本局获赞">👍${escapeHtml(String(endorsedCnt))}</span>`
        : '';
      const encCnt = Number(pl.encounterCount) || 0;
      const encounterHtml = encCnt >= 2
        ? `<span class="stats-encounter-badge" title="本地缓存相遇 ${escapeHtml(String(encCnt))} 次：${escapeHtml(pl.encounterSummaryText || '')}">遇${escapeHtml(String(encCnt))}次</span>`
        : '';
      const rowPkBtn = (!isPlayerPopupMode && !pl.isSelf && (pl.battleTag || pl.customerToken))
        ? `<button type="button" class="stats-row-pk-btn" data-row-pk="1" data-pk-tag="${escapeHtml(pl.battleTag || '')}" data-pk-token="${escapeHtml(pl.customerToken || '')}" title="与该玩家并排 PK 对比">⚔</button>`
        : '';
      const playerCell = (pl.customerToken || pl.battleTag)
        ? `<button type="button" class="stats-player-link"${tokenAttr}${tagAttr} title="${playerTitle}">${escapeHtml(tagText)}</button>${rowPkBtn}${pl.isSelf ? ' <span class="hint-text">(我)</span>' : ''}${encounterHtml}${endorseHtml}`
        : `${escapeHtml(tagText)}${pl.isSelf ? ' (我)' : ''}${encounterHtml}${endorseHtml}`;
      const heroRole = pl.roleName ? `${pl.heroName || '-'} · ${pl.roleName}` : (pl.heroName || '-');
      const heroIcon = safeImageUrl(pl.heroIcon);
      const rankSeasonTag = pl.rankSeason ? `<span class="stats-rank-season-tag">${escapeHtml(formatSeasonTag(pl.rankSeason))}</span>` : '';
      const rankCellHtml = pl.isRanked
        ? `${renderRankBadge(pl.rankText, true)}${rankSeasonTag}`
        : '<span class="rank-badge tier-unranked">未定级</span>';
      const killsHtml = pl.killMax
        ? `<span class="stats-val-max" title="全场最高">${escapeHtml(fmtCount(pl.kills))}</span>`
        : escapeHtml(fmtCount(pl.kills));
      return `
        <tr class="${pl.isSelf ? 'stats-self-row' : ''}">
          <td class="stats-party-cell">${partyCellHtml}</td>
          <td>${playerCell}</td>
          <td>
            <div class="stats-detail-hero-main">
              ${heroIcon ? `<img class="stats-detail-hero-icon" src="${escapeHtml(heroIcon)}" alt="${escapeHtml(pl.heroName || '')}" onerror="this.style.display='none'" />` : ''}
              <span>${escapeHtml(heroRole)}</span>
            </div>
          </td>
          <td>${rankCellHtml}</td>
          <td>${killsHtml} / ${escapeHtml(fmtCount(pl.assists))} / ${escapeHtml(fmtCount(pl.deaths))}</td>
          <td>${escapeHtml(isPer10 ? fmtCount(pl.finalHits) : formatNumber(pl.finalHits ?? 0))}</td>
          ${shareCell(pl.heroDamage ?? 0, teamDmgTotal, Boolean(pl.heroDamageMax), 'dmg')}
          ${shareCell(pl.healing ?? 0, teamHealTotal, Boolean(pl.cureMax), 'heal')}
          <td${pl.resistDamageMax ? ' class="stats-val-max" title="全场最高"' : ''}>${escapeHtml(fmtBig(pl.resistDamage ?? 0))}</td>
          ${shareCell(pl.damageTaken ?? 0, teamTakenTotal, false, 'taken')}
          <td>${escapeHtml(fmtBig(pl.healingTaken ?? 0))}</td>
          <td>${escapeHtml(formatObjectiveSec(pl.objectiveTimeSec ?? 0))}</td>
        </tr>`;
    }).join('')
    : '<tr><td colspan="12" class="hint-text">暂无阵容明细</td></tr>';

  const sortTh = (key, label) => {
    const active = sortKey === key;
    const arrow = active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
    return `<th class="detail-sortable-th ${active ? 'active-sort' : ''}" data-detail-sort-id="${escapeHtml(matchId)}" data-detail-sort-key="${escapeHtml(key)}">${escapeHtml(label)}${arrow}</th>`;
  };
  return `
    <div class="stats-team-box">
      <div class="stats-team-title ${cls}">${escapeHtml(title)}${isPer10 ? ' <span class="hint-text">(每10分钟)</span>' : ''}</div>
      <div class="stats-table-scroll">
        <table class="stats-detail-table">
          <thead>
            <tr>
              <th class="stats-party-th detail-sortable-th" data-detail-sort-id="${escapeHtml(matchId)}" data-detail-sort-key="" title="点击恢复默认组排顺序">组排</th>
              <th>玩家</th><th>英雄</th><th>段位</th>
              ${sortTh('kills', '消灭/助攻/死亡')}
              ${sortTh('finalHits', '最后一击')}
              ${sortTh('heroDamage', '输出伤害')}
              ${sortTh('healing', '治疗量')}
              ${sortTh('resistDamage', '伤害抵挡')}
              ${sortTh('damageTaken', '受到伤害')}
              ${sortTh('healingTaken', '受到治疗')}
              ${sortTh('objectiveTimeSec', '目标时间')}
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
}

function getUnrankedPlayersWithToken(detail) {
  const all = [...(Array.isArray(detail?.allies) ? detail.allies : []), ...(Array.isArray(detail?.enemies) ? detail.enemies : [])];
  return all.filter(pl => !pl.isRanked && String(pl?.customerToken || '').trim());
}

async function backfillMatchRanks(matchId) {
  const id = String(matchId);
  if (statsState.loadingRankBackfillIds.has(id)) return;
  const m = statsState.matches.find(x => String(x.matchId) === id);
  const mode = m?.gameMode || statsState.gameMode;
  const cacheKey = `${statsState.customerToken || 'self'}|${id}|${mode}`;
  const detail = statsState.matchDetailCache.get(cacheKey);
  if (!detail) return;

  const unranked = getUnrankedPlayersWithToken(detail);
  if (!unranked.length) {
    showToast('本局没有可补查历史段位的玩家');
    return;
  }

  const alliesLen = Array.isArray(detail.allies) ? detail.allies.length : 0;
  const enemiesLen = Array.isArray(detail.enemies) ? detail.enemies.length : 0;
  const modeDisplay = detail.gameModeZh || detail.gameMode || mode;
  const is6v6OrOpen = (alliesLen + enemiesLen > 10) || /开放|6v6/i.test(String(modeDisplay || ''));

  const epoch = statsState.queryEpoch;
  statsState.loadingRankBackfillIds.add(id);
  renderStatsMatchList();

  try {
    const res = await dashenApi('/api/dashen/match-ranks', {
      method: 'POST',
      body: JSON.stringify({
        matchId: id,
        gameMode: mode,
        is6v6OrOpen,
        players: unranked.map(pl => ({
          customerToken: pl.customerToken,
          bnetId: pl.bnetId || '',
          roleName: pl.roleName || '',
          heroName: pl.heroName || ''
        }))
      })
    });
    if (epoch !== statsState.queryEpoch) return;
    const latestDetail = statsState.matchDetailCache.get(cacheKey);
    if (!latestDetail) return;

    const rawRanks = res?.ranks;
    const byToken = new Map();
    const byBnet = new Map();
    if (Array.isArray(rawRanks)) {
      for (const item of rawRanks) {
        if (!item || typeof item !== 'object') continue;
        if (item.customerToken) byToken.set(String(item.customerToken), item);
        if (item.bnetId) byBnet.set(String(item.bnetId), item);
      }
    } else if (rawRanks && typeof rawRanks === 'object') {
      for (const [k, v] of Object.entries(rawRanks)) {
        if (v && typeof v === 'object') {
          byToken.set(k, v);
          byBnet.set(k, v);
        }
      }
    }

    let updatedCount = 0;
    for (const pl of [...(latestDetail.allies || []), ...(latestDetail.enemies || [])]) {
      const hit = (pl.customerToken && byToken.get(String(pl.customerToken)))
        || (pl.bnetId && byBnet.get(String(pl.bnetId)));
      if (!hit) continue;
      if (hit.rankText || hit.isRanked) {
        pl.rankText = hit.rankText || pl.rankText;
        pl.rankSeason = hit.rankSeason ?? pl.rankSeason ?? '';
        pl.isRanked = Boolean(hit.isRanked ?? (hit.rankText && !/未定级|unranked/i.test(String(hit.rankText))));
        if (pl.isRanked) updatedCount++;
      }
    }

    const fromCache = Number(res?.fromCacheCount ?? 0);
    const fetched = Number(res?.fetchedCount ?? 0);
    const parts = [];
    if (updatedCount > 0) parts.push(`已补齐 ${updatedCount} 位玩家段位`);
    else parts.push('未查到新的历史段位记录');
    if (fetched > 0 || fromCache > 0) parts.push(`新查 ${fetched} / 缓存 ${fromCache}`);
    if (res?.notice) parts.push(String(res.notice));
    showToast(parts.join(' · '));
  } catch (err) {
    if (epoch !== statsState.queryEpoch) return;
    handleStatsRateLimitError(err);
    showToast(`补查段位失败：${err.message}`);
  } finally {
    if (epoch === statsState.queryEpoch) {
      statsState.loadingRankBackfillIds.delete(id);
      renderStatsMatchList();
    }
  }
}

function findLinkedPotgVideosForMatch(match) {
  if (!match || !(Number(match.beginTs) > 0)) return [];
  if (!Array.isArray(state.videos) || state.videos.length === 0) return [];
  const rawTs = Number(match.beginTs);
  const matchStartMs = rawTs > 1e11 ? rawTs : rawTs * 1000;
  const matchEndMs = matchStartMs + Math.max(Number(match.durationSec) || 600, 180) * 1000;
  const matchHero = String(match.heroName || '').trim();
  const matchMap = String(match.mapName || '').trim();
  return state.videos.filter(v => {
    const vMs = Date.parse(v.capturedAt || v.lastModified || '');
    if (!Number.isFinite(vMs)) return false;
    const vHero = String(v.metadata?.hero || v.detectedHero || '').trim();
    const vMap = String(v.metadata?.map || v.detectedMap || '').trim();
    if (vHero || vMap) {
      if (vMs < matchStartMs - 120_000 || vMs > matchEndMs + 900_000) return false;
      return Boolean((vHero && matchHero && vHero === matchHero) || (vMap && matchMap && vMap === matchMap));
    }
    return vMs >= matchStartMs && vMs <= matchEndMs + 300_000;
  });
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
  const durationSec = Number(d.durationSec) || 0;
  const canPer10 = durationSec >= 60;
  const metricMode = canPer10 && statsState.detailMetricModes.get(id) === 'per10' ? 'per10' : 'total';
  const sortState = statsState.detailSorts.get(id) || null;
  const metricToggleHtml = canPer10
    ? `<div class="stats-detail-metric-toggle" role="group" aria-label="对局数值维度">
         <button type="button" class="mode-seg-btn ${metricMode === 'total' ? 'active' : ''}" data-detail-metric-id="${escapeHtml(id)}" data-detail-metric="total">本局总量</button>
         <button type="button" class="mode-seg-btn ${metricMode === 'per10' ? 'active' : ''}" data-detail-metric-id="${escapeHtml(id)}" data-detail-metric="per10">每10分钟</button>
       </div>`
    : '';
  const resetSortHtml = sortState?.key
    ? `<button type="button" class="chip" data-detail-sort-reset-id="${escapeHtml(id)}">恢复组排顺序</button>`
    : '';
  const swaps = Array.isArray(d.selfHeroSwaps) ? d.selfHeroSwaps : [];
  const hasDetailedSwapStats = swaps.some(sw =>
    (Number(sw.kills) || 0) > 0 || (Number(sw.heroDamage) || 0) > 0 || (Number(sw.healing) || 0) > 0 || (Number(sw.deaths) || 0) > 0 || (Number(sw.weaponAccuracy) || 0) > 0 || (Number(sw.critAccuracy) || 0) > 0
  );
  const swapsHtml = swaps.length
    ? (hasDetailedSwapStats
      ? `<div class="stats-swap-cards">
          ${swaps.map(sw => {
            const rateNum = Number(sw.useTimeRate ?? sw.rate ?? 0) || 0;
            const k = Number(sw.kills) || 0;
            const a = Number(sw.assists) || 0;
            const dt = Number(sw.deaths) || 0;
            const fh = Number(sw.finalHits) || 0;
            const dmg = Number(sw.heroDamage) || 0;
            const heal = Number(sw.healing) || 0;
            const res = Number(sw.resistDamage) || 0;
            const wAcc = Number(sw.weaponAccuracy) || 0;
            const cAcc = Number(sw.critAccuracy) || 0;
            const statItems = [];
            if (k > 0 || a > 0 || dt > 0) statItems.push(`<span>K/A/D <strong>${escapeHtml(`${k}/${a}/${dt}`)}</strong></span>`);
            if (fh > 0) statItems.push(`<span>终结 <strong>${escapeHtml(String(fh))}</strong></span>`);
            if (dmg > 0) statItems.push(`<span>伤害 <strong>${escapeHtml(formatNumber(dmg))}</strong></span>`);
            if (heal > 0) statItems.push(`<span>治疗 <strong>${escapeHtml(formatNumber(heal))}</strong></span>`);
            if (res > 0) statItems.push(`<span>抵挡 <strong>${escapeHtml(formatNumber(res))}</strong></span>`);
            if (wAcc > 0) statItems.push(`<span>命中 <strong>${escapeHtml(wAcc.toFixed(1))}%</strong></span>`);
            if (cAcc > 0) statItems.push(`<span>暴击 <strong>${escapeHtml(cAcc.toFixed(1))}%</strong></span>`);
            return `
              <div class="stats-swap-card">
                <div class="stats-swap-card-head">
                  <strong>${escapeHtml(sw.heroName || '-')}</strong>
                  <span class="hint-text">${escapeHtml(rateNum.toFixed(0))}% · ${escapeHtml(formatDurationSec(sw.useTimeSec))}</span>
                </div>
                ${statItems.length ? `<div class="stats-swap-card-stats">${statItems.join('')}</div>` : ''}
              </div>`;
          }).join('')}
        </div>`
      : swaps.map(sw => {
          const rateNum = Number(sw.useTimeRate ?? sw.rate ?? 0) || 0;
          return `<span class="stats-meta-chip"><strong>${escapeHtml(sw.heroName || '-')}</strong> ${escapeHtml(rateNum.toFixed(0))}% (${escapeHtml(formatDurationSec(sw.useTimeSec))})</span>`;
        }).join(''))
    : '';
  const banSwapHtml = (teamBans.length || enemyBans.length || swaps.length)
    ? `<div class="stats-ban-swap-bar">
        ${teamBans.length ? `<div class="stats-ban-group"><span class="stats-ban-label">我方禁用：</span>${teamBans.map(h => `<span class="stats-meta-chip">${escapeHtml(h)}</span>`).join('')}</div>` : ''}
        ${enemyBans.length ? `<div class="stats-ban-group"><span class="stats-ban-label">敌方禁用：</span>${enemyBans.map(h => `<span class="stats-meta-chip">${escapeHtml(h)}</span>`).join('')}</div>` : ''}
        ${swaps.length ? `<div class="stats-ban-group" style="${hasDetailedSwapStats ? 'width:100%;' : ''}"><span class="stats-ban-label">英雄切换：</span>${swapsHtml}</div>` : ''}
      </div>`
    : '';
  const partySummaryText = buildPartyCompositionSummary(d.allies, d.enemies);
  const teamCompareHtml = buildTeamTotalsCompareHtml(d.allies, d.enemies, metricMode === 'per10');
  const unrankedCount = getUnrankedPlayersWithToken(d).length;
  const isBackfilling = statsState.loadingRankBackfillIds.has(id);
  const backfillBtnHtml = unrankedCount > 0
    ? `<button type="button" class="btn btn-sm stats-backfill-btn" data-backfill-match-id="${escapeHtml(id)}" ${isBackfilling ? 'disabled' : ''}>${isBackfilling ? '补查段位中...' : '补查本局历史段位'}</button>`
    : '';
  const detailLinkedVideos = !isPlayerPopupMode ? findLinkedPotgVideosForMatch(m) : [];
  const detailPotgBtnHtml = detailLinkedVideos.length > 0
    ? `<button type="button" class="stats-potg-link-btn" data-open-potg-id="${escapeHtml(detailLinkedVideos[0].id)}" title="跳转到全场最佳模块播放本局录制的高光视频">🎬 关联高光${detailLinkedVideos.length > 1 ? ` (${detailLinkedVideos.length})` : ''}</button>`
    : '';
  const existingNoteObj = statsState.matchNotes?.[id] || null;
  const existingNoteText = String(existingNoteObj?.note || '');
  const existingNoteTags = Array.isArray(existingNoteObj?.tags) ? existingNoteObj.tags : [];
  const noteStripHtml = `
    <div class="stats-match-note-box" data-match-id="${escapeHtml(id)}">
      <div class="stats-match-note-head">
        <span class="stats-analytics-label">对局复盘笔记</span>
        <div class="stats-note-tags">
          ${MATCH_NOTE_PRESET_TAGS.map(t => `<button type="button" class="stats-note-tag-chip ${existingNoteTags.includes(t) ? 'active' : ''}" data-note-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')}
        </div>
      </div>
      <div class="stats-match-note-editor">
        <input type="text" class="input input-sm stats-note-input" placeholder="记录本局失误、高光时刻或阵容复盘（仅本地保存）..." value="${escapeHtml(existingNoteText)}" />
        <button type="button" class="btn btn-sm btn-accent" data-action="save-match-note">保存笔记</button>
        <button type="button" class="btn btn-sm" data-action="clear-match-note">清空</button>
      </div>
    </div>`;
  return `
    <div class="stats-match-detail">
      <div class="stats-detail-head">
        <div class="stats-detail-head-left">
          ${d.rankRangeText ? `<span class="stats-rank-range-pill">对局段位：${escapeHtml(d.rankRangeText)}</span>` : ''}
          ${partySummaryText ? `<span class="stats-party-summary-pill">${escapeHtml(partySummaryText)}</span>` : ''}
          <span>地图：<strong>${escapeHtml(d.mapName || m.mapName || '-')}</strong> · 模式：${escapeHtml(modeDisplay)} · 结果：${escapeHtml(d.resultText || m.resultText || '-')}${hasScore ? ` (${escapeHtml(String(d.teamScore))} : ${escapeHtml(String(d.opponentScore))})` : ''} · 开始：${escapeHtml(formatMatchTime(d.beginTs ?? m.beginTs))}${durText}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${detailPotgBtnHtml}
          ${metricToggleHtml}
          ${resetSortHtml}
          <button type="button" class="btn btn-sm stats-copy-match-btn" data-copy-match-id="${escapeHtml(id)}">复制战绩摘要</button>
          ${backfillBtnHtml}
          ${d.fromCache ? '<span class="web-tool-badge">本地缓存</span>' : ''}
        </div>
      </div>
      ${banSwapHtml}
      ${teamCompareHtml}
      ${noteStripHtml}
      <div class="stats-teams-stack">
        ${renderTeamTableHtml('友方队伍 (Allies)', 'ally', d.allies, { matchId: id, durationSec, metricMode, sortState })}
        ${renderTeamTableHtml('敌方队伍 (Enemies)', 'enemy', d.enemies, { matchId: id, durationSec, metricMode, sortState })}
      </div>
    </div>`;
}

function populateStatsMatchMapFilter() {
  const sel = $('statsMatchMapFilter');
  if (!sel) return;
  const counts = new Map();
  for (const m of statsState.matches) {
    const name = String(m.mapName || '').trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  const cur = statsState.matchMapFilter || '';
  sel.innerHTML = '<option value="">全部地图</option>' +
    sorted.map(([name, cnt]) =>
      `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${escapeHtml(String(cnt))})</option>`
    ).join('');
  if (cur && counts.has(cur)) {
    sel.value = cur;
  } else {
    if (cur && !counts.has(cur)) statsState.matchMapFilter = '';
    sel.value = '';
  }
}

function renderStatsRecentAnalytics() {
  const bar = $('statsRecentAnalyticsBar');
  if (!bar) return;
  const matches = statsState.matches;
  if (!matches.length) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }

  // Row 1: latest up to 20 matches (newest left)
  const formList = matches.slice(0, 20);
  let streakCls = '';
  let streakCount = 0;
  for (const m of matches) {
    const r = classifyMatchResult(m);
    if (r === 'draw') break;
    if (!streakCls) {
      streakCls = r;
      streakCount = 1;
    } else if (r === streakCls) {
      streakCount++;
    } else {
      break;
    }
  }
  const streakHtml = streakCount >= 2
    ? `<span class="stats-streak-badge ${streakCls}">当前 ${streakCount} ${streakCls === 'win' ? '连胜' : '连败'}</span>`
    : '';

  const formDotsHtml = formList.map(m => {
    const r = classifyMatchResult(m);
    const label = r === 'win' ? '胜' : (r === 'loss' ? '负' : '平');
    const tip = `${m.mapName || '未知地图'} · ${m.heroName || '未知英雄'} · ${m.kills ?? 0}/${m.deaths ?? 0}/${m.assists ?? 0}`;
    return `<button type="button" class="stats-form-dot ${r}" data-jump-match-id="${escapeHtml(String(m.matchId))}" title="${escapeHtml(tip)}">${label}</button>`;
  }).join('');

  // Row 2: top 8 maps by match count
  const mapStats = new Map();
  for (const m of matches) {
    const name = String(m.mapName || '').trim();
    if (!name) continue;
    if (!mapStats.has(name)) mapStats.set(name, { name, total: 0, wins: 0, losses: 0, draws: 0 });
    const st = mapStats.get(name);
    st.total++;
    const r = classifyMatchResult(m);
    if (r === 'win') st.wins++;
    else if (r === 'loss') st.losses++;
    else st.draws++;
  }
  const topMaps = [...mapStats.values()]
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 8);
  const activeMap = statsState.matchMapFilter || '';
  const mapChipsHtml = topMaps.map(st => {
    const decided = st.wins + st.losses;
    const wr = decided > 0 ? Math.round((st.wins / decided) * 100) : null;
    const rec = `${st.wins}胜${st.losses}负${st.draws ? `${st.draws}平` : ''}`;
    const text = wr !== null ? `${st.name} ${rec} (${wr}%)` : `${st.name} ${rec}`;
    return `<button type="button" class="stats-map-wr-chip ${activeMap === st.name ? 'active' : ''}" data-filter-map="${escapeHtml(st.name)}">${escapeHtml(text)}</button>`;
  }).join('');

  // Row 3: top 6 heroes by match count
  const heroStatsMap = new Map();
  for (const m of matches) {
    const name = String(m.heroName || '').trim();
    if (!name) continue;
    if (!heroStatsMap.has(name)) heroStatsMap.set(name, { name, games: 0, wins: 0, losses: 0, kills: 0, deaths: 0 });
    const st = heroStatsMap.get(name);
    st.games++;
    const r = classifyMatchResult(m);
    if (r === 'win') st.wins++;
    else if (r === 'loss') st.losses++;
    st.kills += Number(m.kills) || 0;
    st.deaths += Number(m.deaths) || 0;
  }
  const topHeroes = [...heroStatsMap.values()]
    .sort((a, b) => b.games - a.games || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 6);
  const activeHeroQuery = String(statsState.matchHeroQuery || '').trim().toLowerCase();
  const heroChipsHtml = topHeroes.map(st => {
    const decided = st.wins + st.losses;
    const wr = decided > 0 ? Math.round((st.wins / decided) * 100) : null;
    const toneCls = wr !== null ? (wr >= 55 ? 'good' : (wr < 45 ? 'bad' : 'neutral')) : 'neutral';
    const isActive = activeHeroQuery === st.name.toLowerCase();
    const label = wr !== null ? `${st.name} ${st.wins}胜${st.losses}负 (${wr}%)` : `${st.name} ${st.games}场`;
    const kdText = st.deaths > 0 ? `K/D ${(st.kills / st.deaths).toFixed(2)}` : `${st.kills} 消灭`;
    return `<button type="button" class="stats-recent-hero-pill ${toneCls} ${isActive ? 'active' : ''}" data-filter-hero="${escapeHtml(st.name)}" title="${escapeHtml(`${st.name} · ${kdText}`)}">${escapeHtml(label)}</button>`;
  }).join('');

  bar.innerHTML = `
    <div class="stats-analytics-row">
      <span class="stats-analytics-label">近期胜负走势</span>
      <div class="stats-form-dots">${formDotsHtml}</div>
      ${streakHtml}
    </div>
    ${topMaps.length ? `
    <div class="stats-analytics-row">
      <span class="stats-analytics-label">地图胜率速览</span>
      <div class="stats-map-wr-chips">${mapChipsHtml}</div>
    </div>` : ''}
    ${topHeroes.length ? `
    <div class="stats-analytics-row">
      <span class="stats-analytics-label">近期英雄</span>
      <div class="stats-map-wr-chips">${heroChipsHtml}</div>
    </div>` : ''}`;
  bar.classList.remove('hidden');

  bar.querySelectorAll('[data-jump-match-id]').forEach(btn => {
    btn.onclick = () => {
      const mid = btn.dataset.jumpMatchId;
      if (!mid) return;
      if (!statsState.expandedMatchIds.has(mid)) {
        toggleMatchDetail(mid);
      }
      requestAnimationFrame(() => {
        const el = [...$('statsMatchList').querySelectorAll('.stats-match-item')]
          .find(node => node.dataset.matchId === mid);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    };
  });

  bar.querySelectorAll('[data-filter-map]').forEach(btn => {
    btn.onclick = () => {
      const mapName = btn.dataset.filterMap || '';
      const next = statsState.matchMapFilter === mapName ? '' : mapName;
      statsState.matchMapFilter = next;
      if ($('statsMatchMapFilter')) $('statsMatchMapFilter').value = next;
      renderStatsMatchList();
    };
  });

  bar.querySelectorAll('[data-filter-hero]').forEach(btn => {
    btn.onclick = () => {
      const heroName = btn.dataset.filterHero || '';
      const isSame = String(statsState.matchHeroQuery || '').trim().toLowerCase() === heroName.toLowerCase();
      const next = isSame ? '' : heroName;
      statsState.matchHeroQuery = next;
      if ($('statsMatchHeroSearch')) $('statsMatchHeroSearch').value = next;
      renderStatsMatchList();
    };
  });
}

function renderStatsMatchList() {
  const listEl = $('statsMatchList');
  const matches = statsState.matches;
  if (!statsState.matchNotesLoaded) loadStatsMatchNotes();
  $('statsMatchCountHint').textContent = `当前已加载 ${matches.length} 场（第 ${statsState.page} 页）`;
  $('statsLoadMoreWrap').classList.toggle('hidden', !statsState.hasMore);

  populateStatsMatchMapFilter();
  renderStatsRecentAnalytics();

  const filterCountEl = $('statsMatchFilterCount');

  if (!matches.length) {
    if (filterCountEl) filterCountEl.textContent = '';
    if (!statsState.profile) {
      $('statsMatchCountHint').textContent = '尚未查询玩家对局';
      listEl.innerHTML = `
        <div class="stats-empty-inline">
          <div class="stats-empty-inline-title">尚未查询玩家战绩</div>
          <div class="stats-empty-inline-desc">请在上方输入 BattleTag、点击「查询当前登录账号」或点击好友卡片查看最近对局；也可直接切换「近7天战报」。</div>
        </div>`;
      return;
    }
    const isLeisure = statsState.gameMode === 'leisure';
    const nextMode = isLeisure ? 'sport' : 'leisure';
    const nextLabel = isLeisure ? '切换到竞技比赛' : '切换到快速游戏';
    listEl.innerHTML = `
      <div class="stats-empty-inline">
        <div class="stats-empty-inline-title">当前模式或当前赛季暂未拉取到对局记录。</div>
        <div class="stats-empty-inline-desc">可尝试切换其他赛季，或点击「国服好友（点击直查）」中的好友卡片直接查询。</div>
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
        if (!isPlayerPopupMode && statsState.auth?.authorized) {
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

  const filtered = getFilteredStatsMatches();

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
    const rankSeasonTag = m.rankSeason ? `<span class="stats-rank-season-tag">${escapeHtml(formatSeasonTag(m.rankSeason))}</span>` : '';
    const rankBadgeHtml = m.rankText && String(m.rankText).trim()
      ? `${renderRankBadge(String(m.rankText).trim(), true)}${rankSeasonTag}`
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
    const durStr = Number(m.durationSec) > 0 ? formatDurationSec(m.durationSec) : '';
    const kdaSub = Number(m.finalHits) > 0
      ? `K/D/A · 终结 ${escapeHtml(String(m.finalHits))}`
      : 'K / D / A';
    const subTimeParts = [rel ? timeStr : '', durStr].filter(Boolean).join(' · ');
    const dmgTaken = Number(m.damageTaken) || 0;
    const healTaken = Number(m.healingTaken) || 0;
    const linkedVideos = !isPlayerPopupMode ? findLinkedPotgVideosForMatch(m) : [];
    const potgLinkBtnHtml = linkedVideos.length > 0
      ? `<button type="button" class="stats-potg-link-btn" data-open-potg-id="${escapeHtml(linkedVideos[0].id)}" title="跳转到全场最佳模块播放本局录制的高光视频">🎬 关联高光${linkedVideos.length > 1 ? ` (${linkedVideos.length})` : ''}</button>`
      : '';
    const noteObj = statsState.matchNotes?.[id] || null;
    const notePreviewHtml = hasMatchNoteContent(noteObj)
      ? (() => {
          const nTags = Array.isArray(noteObj.tags) ? noteObj.tags.filter(t => String(t || '').trim()) : [];
          const nText = String(noteObj.note || '').trim();
          const trunc = nText.length > 48 ? `${nText.slice(0, 48)}…` : nText;
          return `<div class="stats-card-note-preview">📝 ${nTags.map(t => `<span class="stats-note-mini-tag">${escapeHtml(t)}</span>`).join('')}${trunc ? `<span class="stats-note-mini-text">${escapeHtml(trunc)}</span>` : ''}</div>`;
        })()
      : '';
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
                ${potgLinkBtnHtml}
              </div>
              <div class="stats-map-sub">${escapeHtml(mapText)} · ${escapeHtml(modeText)}</div>
              ${notePreviewHtml}
            </div>
          </div>
          ${scoreHtml}
          <div>
            <div class="stats-match-kda">${escapeHtml(String(m.kills ?? 0))} / ${escapeHtml(String(m.deaths ?? 0))} / ${escapeHtml(String(m.assists ?? 0))}</div>
            <div class="stats-match-sub">${kdaSub}</div>
          </div>
          <div class="stats-match-metrics">
            <span>伤害 <strong>${escapeHtml(formatNumber(m.heroDamage))}</strong></span>
            <span>治疗 <strong>${escapeHtml(formatNumber(m.healing))}</strong></span>
            <span>抵挡 <strong>${escapeHtml(formatNumber(m.resistDamage ?? 0))}</strong></span>
            ${dmgTaken > 0 ? `<span>承伤 <strong>${escapeHtml(formatNumber(dmgTaken))}</strong></span>` : ''}
            ${healTaken > 0 ? `<span>受疗 <strong>${escapeHtml(formatNumber(healTaken))}</strong></span>` : ''}
          </div>
          <div>
            <div class="stats-match-kda">${escapeHtml(rel || timeStr)}</div>
            ${subTimeParts ? `<div class="stats-match-sub">${escapeHtml(subTimeParts)}</div>` : ''}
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

  listEl.querySelectorAll('.stats-backfill-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const mid = btn.dataset.backfillMatchId;
      if (mid) backfillMatchRanks(mid);
    };
  });

  listEl.querySelectorAll('.stats-copy-match-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const mid = btn.dataset.copyMatchId;
      if (mid) copyMatchSummaryToClipboard(mid);
    };
  });

  listEl.querySelectorAll('.stats-player-link').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      openPlayerPopupOrNavigate(btn.dataset.customerToken || '', btn.dataset.battleTag || '');
    };
  });

  listEl.querySelectorAll('.stats-potg-link-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const vidId = btn.dataset.openPotgId || '';
      if (!vidId) return;
      const target = (state.videos || []).find(v => String(v.id) === vidId);
      if (!target) {
        showToast('未找到对应的本地视频，请刷新全场最佳列表');
        return;
      }
      switchModule('potg');
      openPlayerModal(target);
    };
  });

  listEl.querySelectorAll('[data-detail-metric-id]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const mid = btn.dataset.detailMetricId;
      const modeVal = btn.dataset.detailMetric === 'per10' ? 'per10' : 'total';
      if (!mid) return;
      statsState.detailMetricModes.set(mid, modeVal);
      renderStatsMatchList();
    };
  });

  listEl.querySelectorAll('[data-detail-sort-id]').forEach(th => {
    th.onclick = (e) => {
      e.stopPropagation();
      const mid = th.dataset.detailSortId;
      const key = th.dataset.detailSortKey || '';
      if (!mid) return;
      if (!key) {
        statsState.detailSorts.delete(mid);
      } else {
        const prev = statsState.detailSorts.get(mid);
        if (prev && prev.key === key) {
          statsState.detailSorts.set(mid, { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' });
        } else {
          statsState.detailSorts.set(mid, { key, dir: 'desc' });
        }
      }
      renderStatsMatchList();
    };
  });

  listEl.querySelectorAll('[data-detail-sort-reset-id]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const mid = btn.dataset.detailSortResetId;
      if (!mid) return;
      statsState.detailSorts.delete(mid);
      renderStatsMatchList();
    };
  });

  listEl.querySelectorAll('.stats-match-note-box').forEach(box => {
    const mid = box.dataset.matchId || '';
    if (!mid) return;
    box.onclick = (e) => e.stopPropagation();
    box.querySelectorAll('.stats-note-tag-chip').forEach(chip => {
      chip.onclick = (e) => {
        e.stopPropagation();
        chip.classList.toggle('active');
      };
    });
    const saveBtn = box.querySelector('[data-action="save-match-note"]');
    if (saveBtn) {
      saveBtn.onclick = async (e) => {
        e.stopPropagation();
        const input = box.querySelector('.stats-note-input');
        const noteText = String(input?.value || '').trim();
        const tags = [...box.querySelectorAll('.stats-note-tag-chip.active')].map(b => b.dataset.noteTag).filter(Boolean);
        saveBtn.disabled = true;
        try {
          const res = await dashenApi('/api/dashen/match-notes', {
            method: 'POST',
            body: JSON.stringify({ matchId: mid, note: noteText, tags })
          });
          if (res?.deleted || (!noteText && !tags.length)) {
            delete statsState.matchNotes[mid];
            showToast('已清空笔记');
          } else {
            statsState.matchNotes[mid] = res?.note || { matchId: mid, note: noteText, tags, updatedAt: new Date().toISOString() };
            showToast('对局笔记已保存');
          }
          renderStatsMatchList();
        } catch (err) {
          showToast(`保存笔记失败：${err.message}`);
        } finally {
          saveBtn.disabled = false;
        }
      };
    }
    const clearBtn = box.querySelector('[data-action="clear-match-note"]');
    if (clearBtn) {
      clearBtn.onclick = async (e) => {
        e.stopPropagation();
        clearBtn.disabled = true;
        try {
          await dashenApi(`/api/dashen/match-notes?matchId=${encodeURIComponent(mid)}`, { method: 'DELETE' });
          delete statsState.matchNotes[mid];
          showToast('已清空笔记');
          renderStatsMatchList();
        } catch (err) {
          showToast(`清空笔记失败：${err.message}`);
        } finally {
          clearBtn.disabled = false;
        }
      };
    }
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
  if (key === 'weaponAccuracy' || key === 'critAccuracy') {
    const v = Number(h[key]);
    return Number.isFinite(v) && v > 0 ? v : -1;
  }
  if (key === 'games' || key === 'playTimeSec') return Number(h[key]) || 0;
  const field = resolveHeroMetricField(key);
  return Number(h[field] ?? h[key]) || 0;
}

function renderStatsHeroTable() {
  const wrap = $('statsHeroTableWrap');
  const { list, hasAnyInQueue, qFilter } = getFilteredSortedStatsHeroes();
  const sortKey = statsState.heroSortKey;

  if (!hasAnyInQueue) {
    if (!statsState.profile) {
      wrap.innerHTML = '<div class="hint-text" style="padding:18px;">尚未查询玩家战绩。输入 BattleTag 或点击好友卡片查询后，此处将展示赛季英雄数据。</div>';
      return;
    }
    wrap.innerHTML = '<div class="hint-text" style="padding:18px;">当前队列或赛季暂无赛季英雄统计数据。</div>';
    return;
  }

  if (!list.length) {
    wrap.innerHTML = '<div class="hint-text" style="padding:18px;">没有符合当前搜索或职责筛选条件的英雄数据。</div>';
    return;
  }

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
          ${th('finalHits', `${metricPrefix}最后一击`)}
          ${th('heroDamage', `${metricPrefix}伤害`)}
          ${th('healing', `${metricPrefix}治疗`)}
          ${th('resistDamage', `${metricPrefix}抵挡`)}
          ${th('weaponAccuracy', '命中率')}
          ${th('critAccuracy', '暴击率')}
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
              <td>${escapeHtml(fmtVal(h[resolveHeroMetricField('finalHits')] ?? h.finalHits, false))}</td>
              <td>${escapeHtml(formatNumber(h[resolveHeroMetricField('heroDamage')] ?? h.heroDamage))}</td>
              <td>${escapeHtml(formatNumber(h[resolveHeroMetricField('healing')] ?? h.healing))}</td>
              <td>${escapeHtml(formatNumber(h[resolveHeroMetricField('resistDamage')] ?? h.resistDamage))}</td>
              <td>${escapeHtml(Number(h.weaponAccuracy) > 0 ? `${Number(h.weaponAccuracy).toFixed(1)}%` : '-')}</td>
              <td>${escapeHtml(Number(h.critAccuracy) > 0 ? `${Number(h.critAccuracy).toFixed(1)}%` : '-')}</td>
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

async function prefetchStatsMatches() {
  const btn = $('btnStatsPrefetchMatches');
  if (!btn) return;
  if (statsState.prefetching) {
    statsState.prefetchStop = true;
    btn.textContent = '正在停止...';
    return;
  }
  const origText = '📥 缓存对局详情';
  const epoch = statsState.queryEpoch;
  const filtered = getFilteredStatsMatches();
  if (!filtered.length) {
    showToast('当前列表没有可缓存的对局');
    return;
  }

  statsState.prefetching = true;
  statsState.prefetchStop = false;
  let done = 0;
  let abortedByRateLimit = false;
  try {
    let cachedSet = new Set();
    try {
      const res = await dashenApi('/api/dashen/cached-match-ids');
      if (Array.isArray(res?.ids)) {
        cachedSet = new Set(res.ids.map(String));
      }
    } catch { /* fall back to empty set */ }

    if (statsState.prefetchStop || statsState.queryEpoch !== epoch) return;

    const targets = [];
    for (const m of filtered) {
      const id = String(m.matchId || '');
      if (!id || cachedSet.has(id)) continue;
      targets.push(m);
      if (targets.length >= 10) break;
    }

    if (targets.length === 0) {
      showToast('当前列表对局已全部在本地缓存中！');
      return;
    }

    for (let i = 0; i < targets.length; i++) {
      if (statsState.prefetchStop || statsState.queryEpoch !== epoch) break;
      const m = targets[i];
      const id = String(m.matchId);
      const mode = m?.gameMode || statsState.gameMode;
      const cacheKey = `${statsState.customerToken || 'self'}|${id}|${mode}`;
      btn.textContent = `缓存中 ${i + 1}/${targets.length} (点击停止)`;
      try {
        const qs = new URLSearchParams({
          customerToken: statsState.customerToken || '',
          matchId: id,
          gameMode: mode
        });
        const detail = await dashenApi(`/api/dashen/match-detail?${qs.toString()}`);
        if (statsState.queryEpoch !== epoch) break;
        statsState.matchDetailCache.set(cacheKey, detail);
        done++;
      } catch (err) {
        const msg = String(err?.message || '');
        if (err?.status === 403 || err?.status === 429 || msg.includes('403') || msg.includes('429')) {
          abortedByRateLimit = true;
          handleStatsRateLimitError(err);
          showToast(`触发接口频控（${err.status || '403/429'}），已立即停止缓存（本次已完成 ${done} 局）`);
          break;
        }
      }
      if (i < targets.length - 1 && !statsState.prefetchStop && statsState.queryEpoch === epoch) {
        await new Promise(resolve => setTimeout(resolve, 350));
      }
    }

    if (!abortedByRateLimit && done > 0) {
      showToast(`已安全缓存 ${done} 局对局详情，可在「本地深度分析 / 历史相遇榜」中查看`);
    } else if (!abortedByRateLimit && statsState.prefetchStop) {
      showToast(`已停止缓存（已完成 ${done} 局）`);
    }
  } finally {
    statsState.prefetching = false;
    statsState.prefetchStop = false;
    btn.textContent = origText;
  }
}

function resetStatsAccount(battleTag = '') {
  stopStatsAutoRefresh(true);
  stopStatsCooldownTimer();
  statsState.authReqSeq++;
  statsState.playerReqSeq++;
  statsState.friendsReqSeq++;
  statsState.reportReqSeq++;
  statsState.auth = { authorized: false };
  statsState.loadingPlayer = false;
  statsState.loadingFriends = false;
  statsState.loadingReport = false;
  statsState.friendsSearch = '';
  resetStatsQueryData(true);

  for (const id of ['btnStatsQuery', 'btnStatsQuerySelf', 'btnStatsLoadMore', 'btnStatsRefreshNow',
    'btnStatsLoadFriends', 'btnStatsLoadReport']) {
    $(id).disabled = false;
  }
  for (const id of ['statsFriendsStatus', 'statsReportStatus',
    'statsFooterStatus', 'statsReportBody',
    'statsMatchList', 'statsHeroTableWrap']) {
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
    statsState.loadingRankBackfillIds.clear();
    statsState.detailErrors.clear();
    statsState.reportData = null;
    statsState.reportLoaded = false;
    statsState.friends = [];
    statsState.friendsLoaded = false;
    if ($('statsFriendsStatus')) $('statsFriendsStatus').textContent = '';

    const memCnt = Number(res?.memoryCleared ?? 0);
    const diskCnt = Number(res?.diskCleared ?? 0);
    const msg = `已清空战绩缓存（内存 ${memCnt} 条 / 磁盘 ${diskCnt} 个）`;
    if ($('statsFooterStatus')) $('statsFooterStatus').textContent = msg;
    showToast(msg);

    if (statsState.auth?.authorized && !isPlayerPopupMode) {
      if (!statsState.friendsCollapsed) {
        loadStatsFriends(true);
      } else {
        renderStatsFriends();
      }
      if (statsState.activeSubtab === 'report') {
        loadDashenShareReport(true);
      } else {
        renderStatsMatchList();
      }
    } else {
      if (!isPlayerPopupMode) renderStatsFriends();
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
  const draws = Math.max(0, Number(r.draws ?? Math.max(0, totalGames - wins - losses)) || 0);
  const wrText = formatWinRate(r.winRate, wins, losses, true);
  const gameTimeSec = Number(r.gameTimeSec ?? 0) || 0;
  const gameTimeLabel = gameTimeSec > 0 ? formatPlayTimeHoursMin(gameTimeSec) : '-';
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
          const hPlaySec = Number(h.playTimeSec ?? 0) || 0;
          const hPlayText = hPlaySec > 0 ? formatPlayTimeHoursMin(hPlaySec) : '-';
          return `
            <div class="stats-top3-card">
              <div class="stats-top3-head">
                <span class="stats-top3-rank">#${idx + 1}</span>
                ${icon ? `<img class="stats-top3-icon" src="${escapeHtml(icon)}" alt="${escapeHtml(h.heroName || '')}" onerror="this.style.display='none'" />` : ''}
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13px;">${escapeHtml(h.heroName || '-')} ${h.roleName ? `<span class="tag-pill">${escapeHtml(h.roleName)}</span>` : ''}</div>
                </div>
              </div>
              <div class="stats-top3-metrics">
                <span>场次 <strong>${escapeHtml(String(hGames))}</strong></span>
                <span>胜率 <strong>${escapeHtml(hWr)}</strong></span>
                <span>使用时长 <strong>${escapeHtml(hPlayText)}</strong></span>
              </div>
            </div>`;
        }).join('')}
      </div>`
    : '<div class="hint-text">暂无高频英雄 Top3 数据</div>';

  const rawTeamSizes = Array.isArray(r.teamSizes) ? r.teamSizes : [];
  const nonZeroTeamSizes = rawTeamSizes.filter(ts => {
    const w = Number(ts.wins ?? ts.winCount ?? 0) || 0;
    const l = Number(ts.losses ?? ts.lossCount ?? 0) || 0;
    const g = ts.games != null ? Number(ts.games) : (ts.matchCount != null ? Number(ts.matchCount) : (w + l));
    return g > 0;
  });
  const teamSizes = nonZeroTeamSizes.length ? nonZeroTeamSizes : rawTeamSizes;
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
  const ratingCardHtml = ratingDist.length
    ? `<div class="stats-report-section-card">
        <div class="stats-insights-title"><span>对局评价 / 分段分布</span></div>
        <div class="stats-meta-chips">
          ${ratingDist.map(rd => {
            const name = String(rd.label || rd.name || rd.rankName || rd.tier || rd.rating || '-');
            const val = rd.valueText ?? rd.count ?? rd.games ?? rd.value ?? rd.percent ?? '';
            return `<span class="stats-meta-chip">${escapeHtml(name)}${val !== '' ? ` <strong>${escapeHtml(String(val))}</strong>` : ''}</span>`;
          }).join('')}
        </div>
      </div>`
    : '';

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
      ${draws > 0 ? `<div class="stats-report-stat-card"><span class="stats-report-stat-label">平局</span><span class="stats-report-stat-val">${escapeHtml(formatNumber(draws))}</span></div>` : ''}
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">综合胜率</span><span class="stats-report-stat-val accent">${escapeHtml(wrText)}</span></div>
      <div class="stats-report-stat-card"><span class="stats-report-stat-label">游戏时长</span><span class="stats-report-stat-val cyan">${escapeHtml(gameTimeLabel)}</span></div>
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
        <div class="stats-insights-title"><span>黄金拍档（高胜率队友）</span><span class="hint-text">点击查看详情</span></div>
        ${renderPartnerCardList(r.bestPartners, 'best', '暂无黄金拍档数据')}
      </div>
      <div class="stats-report-section-card">
        <div class="stats-insights-title"><span>毒奶拍档（待磨合队友）</span><span class="hint-text">点击查看详情</span></div>
        ${renderPartnerCardList(r.worstPartners, 'worst', '暂无毒奶拍档数据')}
      </div>
    </div>
    <div class="stats-report-dist-grid ${ratingCardHtml ? '' : 'single-col'}">
      <div class="stats-report-section-card">
        <div class="stats-insights-title"><span>组排人数胜率</span></div>
        ${teamSizesHtml}
      </div>
      ${ratingCardHtml}
    </div>`;

  body.querySelectorAll('.stats-partner-card').forEach(card => {
    card.onclick = () => {
      const tok = card.dataset.customerToken || '';
      const tag = card.dataset.battleTag || '';
      openPlayerPopupOrNavigate(tok, tag === '-' ? '' : tag);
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
  ['searchInput', 'heroFilter', 'mapFilter', 'seasonFilter', 'highlightTypeFilter', 'timeRangeFilter', 'dateFrom', 'dateTo', 'sortSelect', 'favOnly'].forEach(id => {
    $(id).addEventListener('input', () => { renderHeroStatsBar(); renderGallery(); });
    $(id).addEventListener('change', () => {
      if (id === 'timeRangeFilter') {
        $('customDateWrap').classList.toggle('hidden', $('timeRangeFilter').value !== 'custom');
      }
      renderHeroStatsBar();
      renderGallery();
    });
  });
  $('btnResetFilters').onclick = () => {
    $('searchInput').value = '';
    $('heroFilter').value = '';
    $('mapFilter').value = '';
    $('seasonFilter').value = '';
    $('highlightTypeFilter').value = '';
    $('timeRangeFilter').value = '';
    $('dateFrom').value = '';
    $('dateTo').value = '';
    $('favOnly').checked = false;
    $('customDateWrap').classList.add('hidden');
    state.activeTagFilter = '';
    renderTagFilterBar();
    renderHeroStatsBar();
    renderGallery();
  };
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
    btn.onclick = () => selectExportDest(btn.dataset.dest, true);
  });
  $('expAudioMode').addEventListener('change', () => {
    const v = $('expAudioMode').value;
    if (v === 'keep' || v === 'mute' || v === 'normalize') {
      try { localStorage.setItem('ow_exp_audio_mode', v); } catch { /* ignore */ }
    }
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
  ['expTargetSizeMb', 'expCustomRes', 'expCustomFps', 'expSpeed'].forEach(id => {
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
  $('btnStatsOpenEncounters').onclick = openStatsEncountersModal;
  $('btnStatsOpenAnalytics').onclick = openStatsAnalyticsModal;
  document.querySelectorAll('#analyticsTabToggle .analytics-tab-btn').forEach(btn => {
    btn.onclick = () => {
      const nextTab = btn.dataset.anaTab || 'overview';
      statsState.analyticsTab = nextTab;
      if (nextTab === 'notes' && !statsState.matchNotesLoaded) {
        loadStatsMatchNotes().then(() => {
          syncAnalyticsTabUi();
          renderStatsAnalytics(statsState.lastAnalyticsData || {});
        });
      }
      syncAnalyticsTabUi();
      renderStatsAnalytics(statsState.lastAnalyticsData || {});
    };
  });
  $('analyticsSearchInput').oninput = () => {
    statsState.analyticsSearch = $('analyticsSearchInput').value;
    renderStatsAnalytics(statsState.lastAnalyticsData || {});
  };
  const analyticsBodyEl = $('analyticsBody');
  if (analyticsBodyEl) {
    analyticsBodyEl.addEventListener('click', (e) => {
      const th = e.target.closest('[data-ana-sort-table]');
      if (!th) return;
      const tbl = th.dataset.anaSortTable;
      const key = th.dataset.anaSortKey;
      if (!key) return;
      const stateKey = tbl === 'hero' ? 'analyticsHeroSort' : 'analyticsMapSort';
      const prev = statsState[stateKey] || { key: 'games', dir: 'desc' };
      if (prev.key === key) {
        statsState[stateKey] = { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' };
      } else {
        statsState[stateKey] = { key, dir: 'desc' };
      }
      renderStatsAnalytics(statsState.lastAnalyticsData || {});
    });
  }
  const statsMatchListEl = $('statsMatchList');
  if (statsMatchListEl) {
    statsMatchListEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-row-pk]');
      if (!btn) return;
      e.stopPropagation();
      openStatsCompareModal({
        battleTag: btn.dataset.pkTag || '',
        customerToken: btn.dataset.pkToken || '',
        autoRun: true
      });
    });
  }
  $('btnExportAnalyticsCsv').onclick = exportStatsAnalyticsCsv;
  document.querySelectorAll('#encountersFilterToggle .enc-filter-btn').forEach(btn => {
    btn.onclick = () => {
      statsState.encountersFilter = btn.dataset.encFilter || 'all';
      document.querySelectorAll('#encountersFilterToggle .enc-filter-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      renderStatsEncounters();
    };
  });
  $('encountersSearchInput').oninput = () => {
    statsState.encountersSearch = $('encountersSearchInput').value;
    renderStatsEncounters();
  };
  $('btnStatsExportMatchesCsv').onclick = exportStatsMatchesCsv;
  $('btnStatsPrefetchMatches').onclick = prefetchStatsMatches;
  $('btnStatsExportHeroesCsv').onclick = exportStatsHeroesCsv;
  $('btnStatsClearCache').onclick = clearDashenCache;
  $('btnStatsBookmarkPlayer').onclick = toggleCurrentPlayerBookmark;
  $('btnStatsComparePlayer').onclick = openStatsCompareModal;
  $('compareQuickSelect').onchange = () => {
    const sel = $('compareQuickSelect');
    const opt = sel.selectedOptions?.[0];
    if (!opt || !opt.value) return;
    $('compareTagInput').value = opt.dataset.tag || opt.value;
    runStatsCompare(opt.dataset.token || '', opt.dataset.tag || opt.value);
  };
  $('btnRunCompare').onclick = () => {
    const tag = $('compareTagInput').value.trim();
    if (!tag) {
      showToast('请输入对方 BattleTag，例如 Player#12345');
      return;
    }
    const sel = $('compareQuickSelect');
    const opt = sel.selectedOptions?.[0];
    const matchTok = (opt && (opt.dataset.tag || '').toLowerCase() === tag.toLowerCase()) ? (opt.dataset.token || '') : '';
    runStatsCompare(matchTok, tag);
  };
  $('compareTagInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('btnRunCompare').click();
    }
  });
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
  $('btnPopupBack').onclick = () => {
    if (!popupHistory.length) return;
    const prev = popupHistory.pop();
    updatePopupBackButton();
    applyPopupWindowTarget(prev, { pushHistory: false });
  };
  $('btnStatsLoadReport').onclick = () => loadDashenShareReport(true);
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
  $('statsMatchMapFilter').onchange = () => {
    statsState.matchMapFilter = $('statsMatchMapFilter').value;
    renderStatsMatchList();
  };
  $('statsMatchHeroSearch').oninput = () => {
    statsState.matchHeroQuery = $('statsMatchHeroSearch').value;
    renderStatsMatchList();
  };
  $('statsMatchNotedOnly').onchange = () => {
    statsState.matchNotedOnly = $('statsMatchNotedOnly').checked;
    renderStatsMatchList();
  };
  $('statsHeroRoleFilter').onchange = () => {
    statsState.heroRoleFilter = $('statsHeroRoleFilter').value;
    renderStatsHeroTable();
  };
  $('statsHeroSearch').oninput = () => {
    statsState.heroSearch = $('statsHeroSearch').value;
    renderStatsHeroTable();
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
  document.querySelectorAll('.memo-scoped-preset').forEach(btn => {
    btn.onclick = () => {
      $('memoScopedSens').value = btn.dataset.scoped || '';
    };
  });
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
  $('btnPlayerCopyCaption').onclick = copyCurrentPlayerCaption;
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
  $('btnClipSetIn').onclick = setClipInPoint;
  $('btnClipSetOut').onclick = setClipOutPoint;
  $('btnPlayerAutoCut').onclick = async () => {
    const v = state.currentVideo;
    if (!v) return;
    const requestId = ++state.cutReqSeq;
    const btn = $('btnPlayerAutoCut');
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '识别中...';
    try {
      const cut = await api('/api/auto-cut', {
        method: 'POST',
        body: JSON.stringify({ videoId: v.id })
      });
      if (requestId !== state.cutReqSeq || !state.currentVideo || state.currentVideo.id !== v.id) return;
      state.clipInSec = Number(cut.introEndSec);
      state.clipOutSec = (cut.outroStartSec > cut.introEndSec + 0.5) ? Number(cut.outroStartSec) : Number(cut.outroLogoEndSec);
      const p = $('videoPlayer');
      if (Number.isFinite(state.clipInSec) && p) {
        p.currentTime = Math.max(0, state.clipInSec);
      }
      updatePlayerClipBar();
      showToast(cut.message || '已自动填入选区切点');
    } catch (err) {
      if (requestId === state.cutReqSeq) showToast(`识别失败：${err.message}`);
    } finally {
      if (requestId === state.cutReqSeq) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  };
  $('playerClipTrack').addEventListener('click', (e) => {
    const p = $('videoPlayer');
    const dur = p && Number.isFinite(p.duration) && p.duration > 0 ? p.duration : 0;
    if (!dur) return;
    const rect = $('playerClipTrack').getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    p.currentTime = ratio * dur;
    updatePlayerClipTrackUi();
  });
  $('btnClipLoopToggle').onclick = () => {
    state.clipLoop = !state.clipLoop;
    updatePlayerClipBar();
    if (state.clipLoop && (state.clipInSec === null || state.clipOutSec === null)) {
      showToast('请先设置入点 [I] 和出点 [O] 后再循环');
    }
  };
  $('btnClipClear').onclick = () => {
    state.clipInSec = null;
    state.clipOutSec = null;
    state.clipLoop = false;
    updatePlayerClipBar();
  };
  $('btnClipExport').onclick = () => {
    const v = state.currentVideo;
    if (!v) return;
    if (state.clipInSec === null && state.clipOutSec === null) {
      showToast('请先设置入点或出点');
      return;
    }
    const startSec = state.clipInSec;
    const endSec = state.clipOutSec;
    closeModal('playerModal');
    openExportModal(v, startSec, null, endSec);
  };
  $('btnClipExportGif').onclick = () => {
    const v = state.currentVideo;
    if (!v) return;
    if (state.clipInSec === null && state.clipOutSec === null) {
      showToast('请先设置入点或出点');
      return;
    }
    const startSec = state.clipInSec;
    const endSec = state.clipOutSec;
    closeModal('playerModal');
    openExportModal(v, startSec, null, endSec);
    if (state.status?.ffmpegAvailable) {
      selectExportMode('gif');
    } else {
      showToast('当前环境未内置 FFmpeg，无法导出 GIF');
    }
  };
  $('btnPlayerSetCover').onclick = setPlayerCoverFrame;
  $('btnPlayerSnapshot').onclick = snapshotPlayerFrame;
  $('btnPlayerSaveSnapshot').onclick = saveSnapshotPlayerFrame;
  $('videoPlayer').addEventListener('loadedmetadata', updatePlayerClipTrackUi);
  $('videoPlayer').addEventListener('seeked', updatePlayerClipTrackUi);
  $('videoPlayer').addEventListener('timeupdate', () => {
    updatePlayerClipTrackUi();
    if (!state.clipLoop) return;
    if (state.clipInSec === null || state.clipOutSec === null) return;
    if (state.clipOutSec <= state.clipInSec + 0.1) return;
    const p = $('videoPlayer');
    if (p.currentTime >= state.clipOutSec) {
      p.currentTime = state.clipInSec;
    }
  });
  $('videoPlayer').addEventListener('volumechange', () => {
    const p = $('videoPlayer');
    try {
      localStorage.setItem('ow_player_volume', String(p.volume));
      localStorage.setItem('ow_player_muted', String(p.muted));
    } catch { /* ignore */ }
  });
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
  $('btnBatchUntag').onclick = async () => {
    const ids = selectedVisibleVideos().map(v => v.id);
    const tag = $('batchTagInput').value.trim();
    if (!ids.length || !tag) { showToast('请先选择视频并输入要移除的标签'); return; }
    try {
      const result = await api('/api/videos/batch-untag', {
        method: 'POST',
        body: JSON.stringify({ ids, tag })
      });
      const missing = result.missing ? `，${result.missing} 个文件已不可用` : '';
      showToast(`已从 ${result.updated ?? 0} 个视频移除标签${missing}`);
      $('batchTagInput').value = '';
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };
  $('btnBatchApplyMeta').onclick = async () => {
    const ids = selectedVisibleVideos().map(v => v.id);
    const hero = $('batchHeroSelect').value;
    const map = $('batchMapSelect').value;
    if (!ids.length) { showToast('请先选择要修改的视频'); return; }
    if (!hero && !map) { showToast('请先选择要批量应用的英雄或地图'); return; }
    try {
      const payload = { ids };
      if (hero) payload.hero = hero;
      if (map) payload.map = map;
      const result = await api('/api/videos/batch-meta', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      const missing = result.missing ? `，${result.missing} 个文件已不可用` : '';
      const changed = [hero ? `英雄「${hero}」` : '', map ? `地图「${map}」` : ''].filter(Boolean).join('、');
      showToast(`已为 ${result.updated ?? ids.length} 个视频设置${changed}${missing}`);
      $('batchHeroSelect').value = '';
      $('batchMapSelect').value = '';
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };
  $('btnBatchFav').onclick = () => batchFavoriteSelected(true);
  $('btnBatchUnfav').onclick = () => batchFavoriteSelected(false);
  $('btnBatchExport').onclick = () => {
    const selected = selectedVisibleVideos();
    if (!selected.length) { showToast('请先选择要导出的视频'); return; }
    openExportModal(selected[0], null, selected);
  };
  $('btnBatchConcat').onclick = () => {
    const selected = selectedVisibleVideos();
    if (selected.length < 2) { showToast('请至少选择 2 个视频片段来合并集锦'); return; }
    openConcatModal(selected);
  };
  $('btnOpenPotgStats').onclick = openPotgStatsModal;
  const GRID_DENSITY_STORAGE_KEY = 'ow_grid_density';
  const applyGridDensity = (density) => {
    const isCompact = density === 'compact';
    const grid = $('videoGrid');
    const btn = $('btnToggleGridDensity');
    if (grid) grid.classList.toggle('compact-grid', isCompact);
    if (btn) btn.textContent = isCompact ? '标准视图' : '紧凑视图';
  };
  let savedDensity = 'normal';
  try {
    if (localStorage.getItem(GRID_DENSITY_STORAGE_KEY) === 'compact') savedDensity = 'compact';
  } catch { /* ignore */ }
  applyGridDensity(savedDensity);
  $('btnToggleGridDensity').onclick = () => {
    const isCompact = $('videoGrid').classList.contains('compact-grid');
    const next = isCompact ? 'normal' : 'compact';
    try { localStorage.setItem(GRID_DENSITY_STORAGE_KEY, next); } catch { /* ignore */ }
    applyGridDensity(next);
  };
  ['concatTrimIntro', 'concatIntroSec', 'concatTrimOutro', 'concatOutroSec'].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('input', updateConcatDurationSummary);
    el.addEventListener('change', updateConcatDurationSummary);
  });
  $('btnScanDuplicates').onclick = scanDuplicateVideos;
  $('btnConcatSortAsc').onclick = () => {
    state.concatVideos.sort((a, b) => videoTimestampMs(a) - videoTimestampMs(b));
    renderConcatClipList();
  };
  $('btnConcatSortDesc').onclick = () => {
    state.concatVideos.sort((a, b) => videoTimestampMs(b) - videoTimestampMs(a));
    renderConcatClipList();
  };
  document.querySelectorAll('#concatDestToggle .concat-dest-btn').forEach(btn => {
    btn.onclick = () => selectConcatDest(btn.dataset.dest);
  });
  $('btnPickConcatDir').onclick = () => pickFolderInto('concatOutputDir');
  $('btnStartConcat').onclick = startConcatExport;
  $('btnCancelConcat').onclick = async () => {
    const jobId = state.concatJobId;
    if (!jobId) return;
    $('btnCancelConcat').disabled = true;
    try {
      await api(`/api/export/cancel?jobId=${encodeURIComponent(jobId)}`, { method: 'POST' });
    } catch (err) {
      if (state.concatJobId !== jobId) return;
      $('btnCancelConcat').disabled = false;
      showToast(`取消合并任务失败：${err.message}`);
    }
  };
  $('btnCopyConcatFile').onclick = async () => {
    if (!state.concatLastOutputPath) return;
    try {
      await api('/api/files/copy-clipboard', { method: 'POST', body: JSON.stringify({ path: state.concatLastOutputPath }) });
      showToast('已复制到剪贴板，可直接 Ctrl+V 发微信/QQ！');
    } catch (err) {
      showToast(`复制失败：${err.message}`);
    }
  };
  $('btnRevealConcatFile').onclick = () => state.concatLastOutputPath && api('/api/files/reveal', {
    method: 'POST',
    body: JSON.stringify({ path: state.concatLastOutputPath })
  });
  $('btnPreviewConcat').onclick = () => toggleExportPreview(
    'concatPreviewWrap',
    'btnPreviewConcat',
    state.lastConcatJobId,
    state.concatLastOutputPath,
    '集锦预览',
    '▶ 预览集锦'
  );
  $('btnBatchDelete').onclick = deleteSelectedVideos;

  $('btnCleanThumbCache').onclick = async () => {
    const btn = $('btnCleanThumbCache');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/cache/thumbs/clean', { method: 'POST', body: '{}' });
      const deletedCount = Number(res?.deletedCount) || 0;
      const freedBytes = Number(res?.freedBytes) || 0;
      showToast(`已清理 ${deletedCount} 张缩略图，释放 ${formatBytes(freedBytes)}`);
      await refreshCacheInfo();
    } catch (err) {
      showToast(`清理缩略图缓存失败：${err.message}`);
    } finally {
      if (btn) btn.disabled = false;
    }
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
      ['playerModal', 'exportModal', 'concatModal', 'potgStatsModal', 'statsCompareModal', 'statsEncountersModal', 'statsAnalyticsModal', 'migrateModal', 'settingsModal', 'iniModal', 'memoModal', 'linksModal'].forEach(id => {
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
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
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
    } else if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'j' || e.key === 'J')) {
      e.preventDefault();
      p.currentTime = Math.max(0, p.currentTime - 5);
    } else if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      p.currentTime = Math.min(p.duration || Infinity, p.currentTime + 5);
    } else if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key >= '0' && e.key <= '9') {
      if (Number.isFinite(p.duration) && p.duration > 0) {
        e.preventDefault();
        p.currentTime = p.duration * (Number(e.key) / 10);
      }
    } else if (e.key === 'i' || e.key === 'I') {
      e.preventDefault();
      setClipInPoint();
    } else if (e.key === 'o' || e.key === 'O') {
      e.preventDefault();
      setClipOutPoint();
    } else if (e.key === '[') {
      e.preventDefault();
      p.currentTime = Math.max(0, p.currentTime - 0.1);
    } else if (e.key === ']') {
      e.preventDefault();
      p.currentTime = Math.min(p.duration || p.currentTime + 0.1, p.currentTime + 0.1);
    } else if (e.key === ',') {
      e.preventDefault();
      if (!p.paused) p.pause();
      p.currentTime = Math.max(0, p.currentTime - 0.033);
    } else if (e.key === '.') {
      e.preventDefault();
      if (!p.paused) p.pause();
      p.currentTime = Math.min(p.duration || p.currentTime + 0.033, p.currentTime + 0.033);
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      p.muted = !p.muted;
      showToast(p.muted ? '已静音' : '已取消静音');
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      try {
        if (document.fullscreenElement) {
          document.exitFullscreen?.();
        } else {
          p.requestFullscreen?.();
        }
      } catch { }
    }
  });

  window.addEventListener('focus', () => {
    const anyModalOpen = ['playerModal', 'exportModal', 'concatModal', 'potgStatsModal', 'statsCompareModal', 'statsEncountersModal', 'statsAnalyticsModal', 'migrateModal', 'settingsModal', 'iniModal', 'memoModal', 'linksModal']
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
  $('btnPreviewExported').onclick = () => toggleExportPreview(
    'exportPreviewWrap',
    'btnPreviewExported',
    state.lastExportJobId,
    state.lastExportedPath,
    'GIF 预览',
    '▶ 预览成品'
  );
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
  $('btnExportMetadataBackup').onclick = async () => {
    try {
      const data = await api('/api/metadata/export');
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const today = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `ow_companion_backup_${today}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('已导出备份文件');
    } catch (err) {
      showToast(`导出备份失败：${err.message}`);
    }
  };
  $('btnImportMetadataBackup').onclick = () => {
    const inp = $('metadataBackupFile');
    if (inp) {
      inp.value = '';
      inp.click();
    }
  };
  $('metadataBackupFile').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await api('/api/metadata/import', {
        method: 'POST',
        body: JSON.stringify(parsed)
      });
      const vCount = res?.videosImported ?? res?.importedVideos ?? res?.videosCount ?? res?.videoCount ?? 0;
      const bCount = res?.bookmarksImported ?? res?.importedBookmarks ?? res?.bookmarksCount ?? res?.bookmarkCount ?? 0;
      const nCount = res?.matchNotesImported ?? 0;
      showToast(`已恢复 ${vCount} 条视频标注、${bCount} 位收藏玩家${nCount ? `、${nCount} 条对局笔记` : ''}`);
      await loadAll();
      await loadDashenBookmarks();
      if (statsState.matchNotesLoaded || state.activeModule === 'stats') {
        await loadStatsMatchNotes(true);
        renderStatsMatchList();
      }
    } catch (err) {
      showToast(`恢复备份失败：${err.message}`);
    } finally {
      e.target.value = '';
    }
  };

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
  if (isPlayerPopupMode) {
    document.body.classList.add('player-popup-mode');
    switchModule('stats');
    updatePopupBackButton();
    loadDashenBookmarks();
    loadStatsMatchNotes();
    refreshStatsAuthStatus().finally(() => {
      popupReady = true;
      if (pendingPopupTarget) {
        const tgt = pendingPopupTarget;
        pendingPopupTarget = null;
        applyPopupWindowTarget(tgt, { pushHistory: false });
      } else {
        const urlParams = new URLSearchParams(window.location.search);
        const initToken = (urlParams.get('customerToken') || '').trim();
        const initTag = (urlParams.get('battleTag') || '').trim();
        const initMode = (urlParams.get('gameMode') || '').trim();
        const initSeason = urlParams.get('season');
        if (initToken || initTag) {
          applyPopupWindowTarget({
            customerToken: initToken,
            battleTag: initTag,
            gameMode: initMode || undefined,
            season: initSeason !== null ? initSeason : undefined
          }, { pushHistory: false });
        }
      }
    });
  } else {
    let initialModule = 'potg';
    try {
      if (localStorage.getItem(STATS_MODULE_STORAGE_KEY) === 'stats') initialModule = 'stats';
    } catch { /* ignore */ }
    switchModule(initialModule);
    loadAll();
  }
});
