const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const parser = require('../extractors.js');

test('任务自动翻页、包含边界日期、排除范围外评论并按商品 ID 去重', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'chrome-extension://test/sidepanel.html', runScripts: 'outside-only' });
  const { window } = dom;
  Object.defineProperty(window.crypto, 'randomUUID', { value: () => 'task-1' });
  const records = new Map();
  const visited = [];
  let tabUrl = 'https://www.etsy.com/shop/MeiShengArt';
  window.EtsyExtractor = { shopFromUrl: parser.shopFromUrl, validDate: parser.validDate };
  window.EtsyStorage = {
    save: async task => records.set(task.id, structuredClone(task)),
    get: async id => records.get(id),
    list: async () => [...records.values()],
    remove: async id => records.delete(id),
  };
  window.EtsyZip = {};
  window.chrome = {
    tabs: {
      query: async () => [{ url: tabUrl }],
      create: async ({ url }) => {
        tabUrl = url.replace('/shop/', '/au/shop/');
        visited.push(tabUrl);
        return { id: 7, url: tabUrl, status: 'complete' };
      },
      get: async () => ({ id: 7, url: tabUrl, status: 'complete' }),
      update: async (_id, { url }) => {
        tabUrl = url.replace('/shop/', '/au/shop/').replace('/listing/123', '/au/listing/123');
        visited.push(tabUrl);
        return { id: 7, url: tabUrl, status: 'complete' };
      },
      sendMessage: async (_id, { type }) => {
        if (type === 'EXTRACT_PRODUCT') return {
          id: '123', url: 'https://www.etsy.com/listing/123', title: 'Product A',
          images: [{ rank: 1, url: 'https://i.etsystatic.com/one.jpg' }], status: 'ok', error: null,
        };
        if (tabUrl.includes('page=2')) return {
          reviews: [{ key: 'old', date: '2026-10-31', rating: 5, text: 'Old', listingId: '123', listingUrl: 'https://www.etsy.com/listing/123', error: null }],
          nextUrl: null, descending: true,
        };
        return {
          reviews: [
            { key: 'first', date: '2026-11-18', rating: 5, text: 'First', listingId: '123', listingUrl: 'https://www.etsy.com/listing/123', error: null },
            { key: 'second', date: '2026-11-01', rating: 4, text: 'Second', listingId: '123', listingUrl: 'https://www.etsy.com/listing/123', error: null },
          ],
          nextUrl: 'https://www.etsy.com/shop/MeiShengArt/reviews?page=2', descending: true,
        };
      },
    },
  };
  window.eval(fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8'));
  await new Promise(resolve => setTimeout(resolve, 0));
  window.document.getElementById('shopUrl').value = 'https://www.etsy.com/shop/MeiShengArt';
  window.document.getElementById('startDate').value = '2026-11-01';
  window.document.getElementById('endDate').value = '2026-11-18';
  window.document.getElementById('startButton').click();
  for (let index = 0; index < 100 && records.get('task-1')?.status !== 'done'; index++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const task = records.get('task-1');
  assert.equal(task.status, 'done');
  assert.equal(task.pagesSeen, 2);
  assert.deepEqual(task.reviews.map(review => review.key), ['first', 'second']);
  assert.deepEqual(Object.keys(task.products), ['123']);
  assert.ok(visited.some(url => url.includes('page=2')));
  dom.window.close();
});

test('旧任务缺少商品链接时，继续按钮会重读评论并采集商品', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'chrome-extension://test/sidepanel.html', runScripts: 'outside-only' });
  const { window } = dom;
  const existing = {
    id: 'old-task', shopName: 'MeiShengArt', shopUrl: 'https://www.etsy.com/shop/MeiShengArt',
    startDate: '2026-11-01', endDate: '2026-11-18', status: 'partial', stage: 'done',
    cursorUrl: null, pagesSeen: 1, previousOldest: '2026-11-12',
    visitedPages: ['https://www.etsy.com/shop/MeiShengArt/reviews'],
    reviews: [{ key: 'id:1', date: '2026-11-12', rating: 5, text: 'Good', listingId: null, listingUrl: null, error: '评论没有可用的商品链接' }],
    products: {}, errors: [{ scope: 'review', id: 'id:1', message: '评论没有可用的商品链接', at: '2026-11-18T00:00:00Z' }],
    createdAt: '2026-11-18T00:00:00Z', updatedAt: '2026-11-18T00:00:00Z',
  };
  let saved = structuredClone(existing);
  let tabUrl = 'https://www.etsy.com/au/shop/MeiShengArt';
  window.EtsyExtractor = { shopFromUrl: parser.shopFromUrl, validDate: parser.validDate };
  window.EtsyStorage = {
    save: async task => { saved = structuredClone(task); },
    get: async () => saved,
    list: async () => [saved],
    remove: async () => {},
  };
  window.EtsyZip = {};
  window.chrome = { tabs: {
    query: async () => [{ url: tabUrl }],
    create: async ({ url }) => { tabUrl = url.replace('/shop/', '/au/shop/'); return { id: 8, url: tabUrl, status: 'complete' }; },
    get: async () => ({ id: 8, url: tabUrl, status: 'complete' }),
    update: async (_id, { url }) => { tabUrl = url.replace('/shop/', '/au/shop/').replace('/listing/123', '/au/listing/123'); return { id: 8, url: tabUrl, status: 'complete' }; },
    sendMessage: async (_id, { type }) => type === 'EXTRACT_REVIEWS'
      ? { reviews: [{ key: 'id:1', date: '2026-11-12', rating: 5, text: 'Good', listingId: '123', listingUrl: 'https://www.etsy.com/listing/123', error: null }], nextUrl: null, descending: true }
      : { id: '123', url: 'https://www.etsy.com/listing/123', title: 'Recovered product', images: [], status: 'ok', error: null },
  } };
  window.eval(fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8'));
  await new Promise(resolve => setTimeout(resolve, 0));
  window.document.getElementById('resumeButton').click();
  for (let index = 0; index < 100 && saved.status !== 'done'; index++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(saved.status, 'done');
  assert.equal(saved.pagesSeen, 1);
  assert.equal(saved.reviews.length, 1);
  assert.equal(saved.reviews[0].listingId, '123');
  assert.equal(saved.products['123'].title, 'Recovered product');
  assert.equal(saved.errors.length, 0);
  dom.window.close();
});

test('旧任务已保存多张图时导出仍只下载第一张主图', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'chrome-extension://test/sidepanel.html', runScripts: 'outside-only' });
  const { window } = dom;
  let saved = {
    id: 'old-task', shopName: 'MeiShengArt', shopUrl: 'https://www.etsy.com/shop/MeiShengArt',
    startDate: '2026-11-01', endDate: '2026-11-18', status: 'done', stage: 'done',
    pagesSeen: 1, reviews: [{ key: 'id:1', date: '2026-11-12', rating: 5, text: 'Good', listingId: '123', listingUrl: 'https://www.etsy.com/listing/123' }],
    products: { 123: { id: '123', url: 'https://www.etsy.com/listing/123', title: 'Painting', status: 'ok', error: null,
      images: [1, 2, 3].map(rank => ({ rank, url: `https://i.etsystatic.com/${rank}.jpg` })) } },
    errors: [], createdAt: '2026-11-18T00:00:00Z', updatedAt: '2026-11-18T00:00:00Z',
  };
  const fetched = [];
  const archives = [];
  const csvs = [];
  window.EtsyExtractor = { shopFromUrl: parser.shopFromUrl, validDate: parser.validDate };
  window.EtsyStorage = {
    save: async task => { saved = structuredClone(task); },
    get: async () => saved,
    list: async () => [saved],
  };
  window.EtsyZip = {
    create: entries => { archives.push(entries); return new window.Blob(['zip']); },
    csv: (headers, rows) => { csvs.push({ headers, rows }); return ''; },
  };
  window.fetch = async url => {
    fetched.push(url);
    return { ok: true, headers: { get: name => name === 'content-type' ? 'image/jpeg' : null }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  };
  window.URL.createObjectURL = () => 'blob:test';
  window.URL.revokeObjectURL = () => {};
  let downloadId = 0;
  window.chrome = {
    tabs: { query: async () => [{ url: 'https://www.etsy.com/shop/MeiShengArt' }] },
    downloads: {
      download: async () => ++downloadId,
      search: async () => [{ state: 'complete' }],
      onChanged: { addListener: () => {}, removeListener: () => {} },
    },
  };
  window.eval(fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8'));
  await new Promise(resolve => setTimeout(resolve, 0));
  window.document.getElementById('exportButton').click();
  for (let index = 0; index < 100 && !window.document.getElementById('notice').textContent.includes('导出完成'); index++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(window.document.getElementById('notice').textContent.includes('导出完成'), true);
  assert.deepEqual(fetched, ['https://i.etsystatic.com/1.jpg']);
  assert.deepEqual(Array.from(archives[0], entry => entry.name), ['images/123/01.jpg']);
  assert.equal(csvs.find(csv => csv.headers[0] === 'listing_id' && csv.headers.includes('image_count')).rows[0][4], 1);
  assert.equal(csvs.find(csv => csv.headers.includes('source_url')).rows.length, 1);
  dom.window.close();
});
