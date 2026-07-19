(function () {
  'use strict';

  const SETTINGS_DEFAULTS = { enabled: true, autoFetch: true };
  const CARD_SELECTOR = [
    '.job-card-wrapper',
    '.job-card-wrap',
    '.job-card',
    'li.job-card',
    '[data-job-id]'
  ].join(',');
  const TIME_SELECTOR = [
    'time',
    '[class*="publish"]',
    '[class*="update"]',
    '[class*="date"]',
    '[class*="time"]'
  ].join(',');
  const TIME_PATTERN = /(发布于|发布时间|更新时间|更新于|posted|published|updated)\s*[:：]?\s*([^|\n，,。]{1,40})/i;
  const DATE_PATTERN = /((?:今天|昨天|前天)(?:\s+\d{1,2}:\d{2})?|刚刚|\d+\s*(?:分钟|小时|天|周|个月|年)前|\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}(?:[日号]?)?(?:\s+\d{1,2}:\d{2})?|\d{1,2}月\d{1,2}日(?:\s+\d{1,2}:\d{2})?)/;
  const cache = new Map();
  const inFlight = new Set();
  const pendingLabels = new Map();
  let settings = SETTINGS_DEFAULTS;
  let queue = [];
  let activeRequests = 0;

  chrome.storage.sync.get(SETTINGS_DEFAULTS, (stored) => {
    settings = { ...SETTINGS_DEFAULTS, ...stored };
    if (settings.enabled) scan();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (changes.enabled) settings.enabled = changes.enabled.newValue;
    if (changes.autoFetch) settings.autoFetch = changes.autoFetch.newValue;
    if (settings.enabled) scan();
    else removeInjectedLabels();
  });

  const observer = new MutationObserver(() => {
    if (settings.enabled) scheduleScan();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  let scanTimer;
  function scheduleScan() {
    window.clearTimeout(scanTimer);
    scanTimer = window.setTimeout(scan, 180);
  }

  function scan() {
    if (!settings.enabled || !document.body) return;
    document.querySelectorAll(CARD_SELECTOR).forEach(processCard);
    processDetailPage();
    pumpQueue();
  }

  function processCard(card) {
    if (!(card instanceof HTMLElement) || card.dataset.bzjProcessed === '1') return;
    const holder = findCardTitleHolder(card);
    if (!holder) return;
    card.dataset.bzjProcessed = '1';
    const label = createLabel('loading', '发布时间读取中…');
    holder.appendChild(label);

    const direct = findTimestamp(card);
    if (direct) {
      setLabel(label, direct, 'direct');
      return;
    }
    if (!settings.autoFetch) {
      setLabel(label, '页面未提供发布时间', 'error');
      return;
    }
    const link = getJobLink(card);
    if (!link) {
      setLabel(label, '页面未提供发布时间', 'error');
      return;
    }
    const cached = cache.get(link);
    if (cached) {
      setLabel(label, cached, 'detail');
      return;
    }
    if (pendingLabels.has(link)) {
      pendingLabels.get(link).push(label);
    } else {
      pendingLabels.set(link, [label]);
      queue.push(link);
    }
  }

  function findCardTitleHolder(card) {
    return card.querySelector('.job-name, .job-title, [class*="job-name"], [class*="job-title"], h3, h4') || card.firstElementChild;
  }

  function getJobLink(card) {
    const anchor = card.matches('a[href*="job_detail"], a[href*="/job/"]')
      ? card
      : card.querySelector('a[href*="job_detail"], a[href*="/job/"]');
    if (!anchor || !anchor.href || !/^https?:$/.test(new URL(anchor.href).protocol)) return null;
    return anchor.href.split('#')[0];
  }

  function createLabel(state, text) {
    const label = document.createElement('span');
    label.className = 'bzj-posted-time';
    label.dataset.state = state;
    label.title = text;
    label.textContent = text;
    return label;
  }

  function setLabel(label, text, state) {
    label.dataset.state = state;
    label.title = text;
    label.textContent = `发布时间：${text}`;
  }

  function pumpQueue() {
    while (activeRequests < 3 && queue.length) {
      const link = queue.shift();
      if (!link || inFlight.has(link)) continue;
      const labels = pendingLabels.get(link) || [];
      inFlight.add(link);
      activeRequests += 1;
      fetchTimestamp(link).then((timestamp) => {
        if (timestamp) {
          cache.set(link, timestamp);
          labels.forEach((label) => setLabel(label, timestamp, 'detail'));
        } else {
          labels.forEach((label) => setLabel(label, '暂未获取到', 'error'));
        }
      }).catch(() => labels.forEach((label) => setLabel(label, '暂未获取到', 'error')))
        .finally(() => {
          activeRequests -= 1;
          inFlight.delete(link);
          pendingLabels.delete(link);
          pumpQueue();
        });
    }
  }

  async function fetchTimestamp(url) {
    const response = await fetch(url, { credentials: 'include', cache: 'force-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    return findTimestamp(parsed);
  }

  function findTimestamp(root) {
    const candidates = [];
    root.querySelectorAll('[data-publish-time], [data-update-time], meta[itemprop="datePosted"], meta[property="article:published_time"]').forEach((node) => {
      candidates.push(node.getAttribute('content') || node.getAttribute('data-publish-time') || node.getAttribute('data-update-time') || node.textContent);
    });
    root.querySelectorAll(TIME_SELECTOR).forEach((node) => candidates.push(node.textContent));
    root.querySelectorAll('script').forEach((node) => {
      const source = node.textContent || '';
      const match = source.match(/(?:publishTime|publishedTime|datePosted|updateTime|releaseTime)"?\s*:\s*"([^"\n]+)"/i);
      if (match) candidates.push(match[1]);
    });
    candidates.push(root.body ? root.body.textContent : root.textContent);
    for (const candidate of candidates) {
      const value = cleanTimestamp(candidate);
      if (value) return value;
    }
    return null;
  }

  function cleanTimestamp(value) {
    if (!value) return null;
    const text = String(value).replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const labeled = text.match(TIME_PATTERN);
    const source = labeled ? labeled[2] : text;
    const date = source.match(DATE_PATTERN);
    return date ? date[1].trim() : null;
  }

  function processDetailPage() {
    if (!/(?:job_detail|job)\//.test(location.pathname)) return;
    const title = document.querySelector('.job-detail-header .name, .job-title, .job-name, h1');
    if (!title || title.querySelector('.bzj-posted-time')) return;
    const timestamp = findTimestamp(document);
    if (timestamp) {
      const label = createLabel('detail', `发布时间：${timestamp}`);
      title.appendChild(label);
    }
  }

  function removeInjectedLabels() {
    document.querySelectorAll('.bzj-posted-time').forEach((label) => label.remove());
    document.querySelectorAll(CARD_SELECTOR).forEach((card) => { delete card.dataset.bzjProcessed; });
    queue = [];
    pendingLabels.clear();
  }

  window.addEventListener('popstate', scheduleScan);
  window.addEventListener('hashchange', scheduleScan);
  const originalPushState = history.pushState;
  history.pushState = function () {
    const result = originalPushState.apply(this, arguments);
    scheduleScan();
    return result;
  };
})();
