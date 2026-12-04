(() => {
  const $ = id => document.getElementById(id);
  const storage = globalThis.EtsyStorage;
  const extractor = globalThis.EtsyExtractor;
  const zip = globalThis.EtsyZip;
  const MAX_PAGES = 250;
  const MAX_IMAGE_BYTES = 20_000_000;
  const ZIP_PART_BYTES = 150_000_000;
  let task = null;
  let running = false;
  let stopRequested = false;
  let workTabId = null;

  function localDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function notice(message, error = false) {
    $('notice').textContent = message;
    $('notice').classList.toggle('error', error);
  }

  function statusText(value) {
    return ({ running: '运行中', paused: '已暂停', done: '已完成', partial: '部分失败', failed: '失败', exporting: '导出中' })[value] || '暂无任务';
  }

  async function save() {
    task.updatedAt = new Date().toISOString();
    await storage.save(task);
    render();
  }

  function addIssue(scope, id, message) {
    task.errors.push({ scope, id: String(id || ''), message: String(message), at: new Date().toISOString() });
  }

  async function refreshTaskList() {
    const tasks = await storage.list();
    const select = $('taskSelect');
    select.replaceChildren();
    if (!tasks.length) {
      const option = new Option('暂无任务', '');
      select.add(option);
    } else {
      for (const item of tasks) {
        const option = new Option(`${item.shopName} · ${item.startDate} 至 ${item.endDate} · ${statusText(item.status)}`, item.id);
        select.add(option);
      }
      select.value = task?.id || tasks[0].id;
    }
  }

  function render() {
    const badge = $('statusBadge');
    badge.textContent = statusText(task?.status);
    badge.classList.toggle('error', ['failed', 'partial', 'paused'].includes(task?.status));
    $('pagesCount').textContent = task?.pagesSeen || 0;
    $('reviewsCount').textContent = task?.reviews.length || 0;
    $('productsCount').textContent = task ? Object.keys(task.products).length : 0;
    $('errorsCount').textContent = task?.errors.length || 0;
    const phase = task?.stage === 'reviews' ? `评论采集 · 第 ${task.pagesSeen + 1} 页`
      : task?.stage === 'products' ? '商品标题与主图采集'
      : task?.stage === 'done' ? '采集结束，可以导出结果' : '先从店铺主页开始。';
    $('phaseText').textContent = task ? `${task.shopName} · ${phase}` : phase;
    $('pauseButton').disabled = !running || task?.status === 'exporting';
    $('resumeButton').disabled = running || !task || !['paused', 'failed', 'partial'].includes(task.status);
    $('exportButton').disabled = running || !task;
    $('deleteButton').disabled = running || !task;
    $('startButton').disabled = running;
    $('taskSelect').disabled = running;
    const list = $('errorList');
    list.replaceChildren();
    for (const issue of (task?.errors || []).slice(-100).reverse()) {
      const li = document.createElement('li');
      li.textContent = `${issue.scope}${issue.id ? ` ${issue.id}` : ''}：${issue.message}`;
      list.append(li);
    }
    if (task && !running) $('taskSelect').value = task.id;
  }

  function samePage(actual, wanted) {
    try {
      const a = new URL(actual);
      const w = new URL(wanted);
      if (!['etsy.com', 'www.etsy.com'].includes(a.hostname)) return false;
      const normalized = path => path.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/(?:shop|listing)\/)/i, '');
      const actualPath = normalized(a.pathname);
      const wantedPath = normalized(w.pathname);
      const listing = wantedPath.match(/^\/listing\/(\d+)/);
      if (listing) return new RegExp(`^/listing/${listing[1]}(?:/|$)`).test(actualPath);
      if (actualPath.replace(/\/$/, '').toLowerCase() !== wantedPath.replace(/\/$/, '').toLowerCase()) return false;
      if (/\/reviews\/?$/i.test(wantedPath)) {
        return Number(a.searchParams.get('page') || 1) === Number(w.searchParams.get('page') || 1);
      }
      return true;
    } catch { return false; }
  }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function ensureWorkTab(url) {
    if (workTabId) {
      try { await chrome.tabs.get(workTabId); return workTabId; }
      catch { workTabId = null; }
    }
    const tab = await chrome.tabs.create({ url, active: true });
    workTabId = tab.id;
    return workTabId;
  }

  async function navigate(url) {
    const tabId = await ensureWorkTab(url);
    const existing = await chrome.tabs.get(tabId);
    if (!samePage(existing.url || '', url) && !samePage(existing.pendingUrl || '', url)) {
      await chrome.tabs.update(tabId, { url });
    }
    const deadline = Date.now() + 50_000;
    while (Date.now() < deadline) {
      if (stopRequested) throw new Error('任务已暂停');
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete' && samePage(tab.url || '', url)) return tabId;
      await sleep(300);
    }
    throw new Error(`页面加载超时：${url}`);
  }

  async function readPage(tabId, type) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        const response = await chrome.tabs.sendMessage(tabId, { type });
        if (response) return response;
      } catch { /* Content script may not be ready after navigation. */ }
      await sleep(350);
    }
    throw new Error('无法读取页面；请检查 Etsy 页面是否显示访问验证或浏览器错误');
  }

  async function collectReviews() {
    while (task.stage === 'reviews') {
      if (stopRequested) return;
      if (task.pagesSeen >= MAX_PAGES) throw new Error(`达到 ${MAX_PAGES} 页上限，日期范围可能尚未采集完整`);
      const url = task.cursorUrl;
      const tabId = await navigate(url);
      const page = await readPage(tabId, 'EXTRACT_REVIEWS');
      if (page.error) {
        const error = new Error(page.error);
        error.code = page.code;
        throw error;
      }
      if (!page.descending) throw new Error('评论页没有按最新日期排列，已停止以避免遗漏');
      if (task.previousOldest && page.reviews[0]?.date > task.previousOldest) {
        throw new Error('翻页后的日期晚于上一页，无法保证日期范围完整');
      }
      const positions = new Map(task.reviews.map((item, index) => [item.key, index]));
      for (const review of page.reviews) {
        if (review.date < task.startDate || review.date > task.endDate) continue;
        if (positions.has(review.key)) task.reviews[positions.get(review.key)] = review;
        else {
          positions.set(review.key, task.reviews.length);
          task.reviews.push(review);
        }
        if (review.error) addIssue('review', review.key, review.error);
      }
      task.pagesSeen += 1;
      task.previousOldest = page.reviews.at(-1)?.date || task.previousOldest;
      const reachedStart = page.reviews.some(item => item.date < task.startDate);
      if (reachedStart || !page.nextUrl) {
        task.stage = 'products';
        task.cursorUrl = null;
      } else {
        if (page.nextUrl === url || task.visitedPages.includes(page.nextUrl)) {
          throw new Error('评论页翻页出现重复，已停止以避免漏采或死循环');
        }
        task.cursorUrl = page.nextUrl;
      }
      task.visitedPages.push(url);
      await save();
      await refreshTaskList();
    }
  }

  async function collectProducts() {
    const listings = new Map();
    for (const review of task.reviews) {
      if (review.listingId && review.listingUrl) listings.set(review.listingId, review.listingUrl);
    }
    for (const [id, url] of listings) {
      if (stopRequested) return;
      if (task.products[id]) continue;
      const tabId = await navigate(url);
      const product = await readPage(tabId, 'EXTRACT_PRODUCT');
      if (product.error && product.code === 'ACCESS_BLOCKED') {
        const error = new Error(product.error);
        error.code = product.code;
        throw error;
      }
      if (product.error && product.code) {
        task.products[id] = { id, url, title: null, images: [], status: 'error', error: product.error };
      } else {
        task.products[id] = product;
      }
      if (task.products[id].error) addIssue('product', id, task.products[id].error);
      await save();
      await refreshTaskList();
    }
    if (!stopRequested) task.stage = 'done';
  }

  async function run() {
    if (!task || running) return;
    running = true;
    stopRequested = false;
    task.status = 'running';
    await save();
    await refreshTaskList();
    notice('正在采集，请保持侧边栏打开。');
    try {
      if (task.stage === 'reviews') await collectReviews();
      if (!stopRequested && task.stage === 'products') await collectProducts();
      if (stopRequested) {
        task.status = 'paused';
        notice('已暂停。进度已保存。');
      } else {
        task.status = task.errors.length ? 'partial' : 'done';
        notice(task.status === 'done' ? '采集完成，可以导出。' : '采集结束；部分项目失败，仍可导出已取得的内容。');
      }
    } catch (error) {
      if (stopRequested) {
        task.status = 'paused';
        notice('已暂停。进度已保存。');
      } else {
        task.status = task.reviews.length ? 'paused' : 'failed';
        addIssue(task.stage === 'reviews' ? 'page' : 'product', task.cursorUrl || '', error.message || String(error));
        notice(error.message || String(error), true);
      }
    } finally {
      running = false;
      await save();
      await refreshTaskList();
    }
  }

  function imageExtension(contentType) {
    return ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' })[contentType.toLowerCase()] || null;
  }

  async function fetchImage(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.etsystatic.com') || parsed.hostname.startsWith('v.')) {
      throw new Error('不是允许的 Etsy 静态图片地址');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(url, { credentials: 'omit', signal: controller.signal });
      if (!response.ok) throw new Error(`图片返回 HTTP ${response.status}`);
      const kind = (response.headers.get('content-type') || '').split(';')[0].trim();
      const extension = imageExtension(kind);
      if (!extension) throw new Error(`不支持的图片类型：${kind || '未知'}`);
      if (Number(response.headers.get('content-length') || 0) > MAX_IMAGE_BYTES) throw new Error('图片超过 20 MB');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error('图片超过 20 MB');
      return { bytes, extension };
    } finally { clearTimeout(timer); }
  }

  async function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    try {
      const id = await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { chrome.downloads.onChanged.removeListener(changed); reject(new Error(`下载超时：${filename}`)); }, 180_000);
        const finish = error => {
          clearTimeout(timeout);
          chrome.downloads.onChanged.removeListener(changed);
          error ? reject(error) : resolve();
        };
        const changed = delta => {
          if (delta.id !== id || !delta.state) return;
          if (delta.state.current === 'complete') finish();
          if (delta.state.current === 'interrupted') finish(new Error(`下载中断：${filename}`));
        };
        chrome.downloads.onChanged.addListener(changed);
        chrome.downloads.search({ id }).then(items => {
          if (items[0]?.state === 'complete') finish();
          if (items[0]?.state === 'interrupted') finish(new Error(`下载中断：${filename}`));
        }).catch(finish);
      });
    } finally { URL.revokeObjectURL(url); }
  }

  async function exportTask() {
    if (!task || running) return;
    running = true;
    const prior = task.status;
    task.status = 'exporting';
    await save();
    notice('正在获取商品主图并制作 ZIP。请保持侧边栏打开。');
    const prefix = `${task.shopName}-${task.startDate}-${task.endDate}`;
    const manifest = [];
    let partEntries = [];
    let partRows = [];
    let partBytes = 0;
    let partNumber = 0;
    const archives = [];
    const flushPart = async () => {
      if (!partEntries.length) return;
      partNumber += 1;
      const filename = `${prefix}-images-${String(partNumber).padStart(3, '0')}.zip`;
      await downloadBlob(zip.create(partEntries), filename);
      for (const row of partRows) row.archive = filename;
      archives.push(filename);
      partEntries = [];
      partRows = [];
      partBytes = 0;
    };
    try {
      for (const product of Object.values(task.products)) {
        for (const image of (product.images || []).slice(0, 1)) {
          const row = { listingId: product.id, rank: image.rank, sourceUrl: image.url, archive: '', path: '', error: '' };
          manifest.push(row);
          try {
            const file = await fetchImage(image.url);
            if (partBytes + file.bytes.length > ZIP_PART_BYTES) await flushPart();
            row.path = `images/${product.id}/${String(image.rank).padStart(2, '0')}.${file.extension}`;
            partEntries.push({ name: row.path, data: file.bytes });
            partRows.push(row);
            partBytes += file.bytes.length;
          } catch (error) {
            row.error = error.message || String(error);
            addIssue('image', `${product.id}/${image.rank}`, row.error);
          }
          notice(`正在处理图片：${manifest.length} 张`);
        }
      }
      await flushPart();
      const reviews = [...task.reviews].sort((a, b) => b.date.localeCompare(a.date));
      const products = Object.values(task.products).sort((a, b) => a.id.localeCompare(b.id));
      const files = [
        { name: 'reviews.csv', data: zip.csv(
          ['shop', 'published_date', 'rating', 'review_text', 'listing_id', 'listing_url', 'product_title', 'product_status', 'error'],
          reviews.map(r => [task.shopName, r.date, r.rating, r.text, r.listingId, r.listingUrl,
            task.products[r.listingId]?.title, task.products[r.listingId]?.status || 'missing', r.error || task.products[r.listingId]?.error || ''])
        ) },
        { name: 'products.csv', data: zip.csv(
          ['listing_id', 'listing_url', 'title', 'status', 'image_count', 'error'],
          products.map(p => [p.id, p.url, p.title, p.status, Math.min(p.images.length, 1), p.error])
        ) },
        { name: 'product_images.csv', data: zip.csv(
          ['listing_id', 'rank', 'source_url', 'archive', 'path', 'error'],
          manifest.map(row => [row.listingId, row.rank, row.sourceUrl, row.archive, row.path, row.error])
        ) },
        { name: 'errors.csv', data: zip.csv(
          ['scope', 'id', 'message', 'at'], task.errors.map(e => [e.scope, e.id, e.message, e.at])
        ) },
        { name: 'README.txt', data: `店铺：${task.shopName}\n日期范围：${task.startDate} 至 ${task.endDate}（含两端）\n评论：${task.reviews.length}\n商品：${products.length}\n每件商品最多下载一张静态主图。\n图片压缩包：${archives.join(', ') || '无'}\n图片清单中的 archive + path 对应实际图片。\n` },
      ];
      await downloadBlob(zip.create(files), `${prefix}-data.zip`);
      notice(`导出完成：数据 ZIP 和 ${archives.length} 个图片 ZIP。`);
    } catch (error) {
      addIssue('export', '', error.message || String(error));
      notice(`导出中断：${error.message || String(error)}`, true);
    } finally {
      task.status = prior;
      running = false;
      await save();
      await refreshTaskList();
    }
  }

  async function startTask() {
    const shop = extractor.shopFromUrl($('shopUrl').value);
    const startDate = $('startDate').value;
    const endDate = $('endDate').value;
    if (!shop) return notice('请输入 Etsy 店铺主页链接。', true);
    if (!extractor.validDate(startDate) || !extractor.validDate(endDate) || startDate > endDate) {
      return notice('请选择有效的起止日期。', true);
    }
    task = {
      id: crypto.randomUUID(), shopName: shop.name, shopUrl: shop.url, startDate, endDate,
      status: 'paused', stage: 'reviews', cursorUrl: `${shop.url}/reviews`,
      pagesSeen: 0, previousOldest: null, visitedPages: [], reviews: [], products: {}, errors: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    workTabId = null;
    await save();
    await refreshTaskList();
    await run();
  }

  async function resumeTask() {
    if (!task || running) return;
    const missingLinks = task.reviews.some(review => !review.listingId || !review.listingUrl);
    if (missingLinks) {
      task.stage = 'reviews';
      task.cursorUrl = `${task.shopUrl}/reviews`;
      task.pagesSeen = 0;
      task.previousOldest = null;
      task.visitedPages = [];
      task.errors = task.errors.filter(issue => issue.scope !== 'review' && issue.scope !== 'page');
      notice('正在重新解析评论页和商品链接。');
    } else if (task.stage === 'done') {
      for (const [id, product] of Object.entries(task.products)) {
        if (product.status !== 'ok') delete task.products[id];
      }
      task.errors = task.errors.filter(e => e.scope === 'review');
      task.stage = 'products';
    } else {
      task.errors = task.errors.filter(e => e.scope !== 'page' && e.scope !== 'product');
    }
    workTabId = null;
    await run();
  }

  async function init() {
    const today = new Date();
    const monthAgo = new Date(today);
    monthAgo.setDate(monthAgo.getDate() - 30);
    $('startDate').value = localDate(monthAgo);
    $('endDate').value = localDate(today);
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      const shop = extractor.shopFromUrl(active?.url || '');
      if (shop) $('shopUrl').value = shop.url;
      const tasks = await storage.list();
      for (const item of tasks.filter(value => ['running', 'exporting'].includes(value.status))) {
        item.status = 'paused';
        await storage.save(item);
      }
      task = tasks[0] || null;
      await refreshTaskList();
      render();
    } catch (error) { notice(`初始化失败：${error.message || String(error)}`, true); }
  }

  $('startButton').addEventListener('click', () => startTask().catch(error => notice(error.message, true)));
  $('pauseButton').addEventListener('click', () => { stopRequested = true; notice('正在暂停，等待当前页面处理完成…'); });
  $('resumeButton').addEventListener('click', () => resumeTask().catch(error => notice(error.message, true)));
  $('exportButton').addEventListener('click', () => exportTask().catch(error => notice(error.message, true)));
  $('taskSelect').addEventListener('change', async event => {
    task = await storage.get(event.target.value);
    render();
  });
  $('deleteButton').addEventListener('click', async () => {
    if (!task || running || !confirm(`删除 ${task.shopName} 的本地任务与结果？`)) return;
    await storage.remove(task.id);
    task = (await storage.list())[0] || null;
    await refreshTaskList();
    render();
    notice('已删除本地任务。已下载的 ZIP 不受影响。');
  });
  init();
})();
