/* Reads rendered public page content only. No Etsy API or hidden endpoints. */
(() => {
  const MONTHS = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  };
  const CARD_SELECTOR = 'li[data-review-region], [data-review-id], [data-testid*="review-card"], [data-testid*="review-item"], article[id*="review"]';
  const LOCALE_PREFIX = '(?:/[a-z]{2}(?:-[a-z]{2})?)?';

  function dateFromText(raw) {
    const text = String(raw || '');
    const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (iso) {
      const value = `${iso[1]}-${iso[2]}-${iso[3]}`;
      return validDate(value) ? value : null;
    }
    let match = text.match(/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b/);
    let month, day, year;
    if (match) {
      month = MONTHS[match[1].slice(0, 3).toLowerCase()];
      day = Number(match[2]);
      year = Number(match[3]);
    } else {
      match = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9}),?\s+(\d{4})\b/);
      if (!match) return null;
      day = Number(match[1]);
      month = MONTHS[match[2].slice(0, 3).toLowerCase()];
      year = Number(match[3]);
    }
    if (!month) return null;
    const value = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return validDate(value) ? value : null;
  }

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }

  function shopFromUrl(raw) {
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:' || !['etsy.com', 'www.etsy.com'].includes(url.hostname)) return null;
      const match = url.pathname.match(new RegExp(`^${LOCALE_PREFIX}/shop/([A-Za-z0-9_-]{1,80})(?:/reviews)?/?$`, 'i'));
      return match ? { name: match[1], url: `https://www.etsy.com/shop/${match[1]}` } : null;
    } catch { return null; }
  }

  function listingFromUrl(raw, base = 'https://www.etsy.com') {
    try {
      const url = new URL(raw, base);
      if (url.protocol !== 'https:' || !['etsy.com', 'www.etsy.com'].includes(url.hostname)) return null;
      const match = url.pathname.match(new RegExp(`^${LOCALE_PREFIX}/listing/(\\d+)(?:/|$)`, 'i'));
      return match ? { id: match[1], url: `https://www.etsy.com/listing/${match[1]}` } : null;
    } catch { return null; }
  }

  function accessError(doc) {
    const title = (doc.title || '').toLowerCase();
    const body = (doc.body?.innerText || doc.body?.textContent || '').slice(0, 3000).toLowerCase();
    if (/captcha|device check|verify you are human|access denied|temporarily blocked|robot check/.test(`${title} ${body}`)) {
      return 'Etsy 要求验证或限制了当前浏览器访问';
    }
    return null;
  }

  function reviewCards(doc) {
    const cards = [...doc.querySelectorAll(CARD_SELECTOR)];
    return cards.filter(card => !cards.some(other => other !== card && other.contains(card)));
  }

  function ratingOf(card) {
    const hidden = card.querySelector('input[name="rating"][value]');
    const num = Number(hidden?.value);
    if (Number.isInteger(num) && num >= 1 && num <= 5) return num;
    for (const node of card.querySelectorAll('.stars-svg .screen-reader-only, [aria-label*="star" i], [aria-label*="rating" i]')) {
      const match = (node.textContent || node.getAttribute('aria-label') || '').match(/([1-5])\s*(?:out of 5|stars?|\/5)/i);
      if (match) return Number(match[1]);
    }
    return null;
  }

  function textOf(card) {
    const selectors = [
      '.wt-sem-text-secondary .prose', '[data-testid*="review-text"]',
      '[data-testid*="review-content"]', '[itemprop="reviewBody"]', '.review-text',
    ];
    for (const selector of selectors) {
      const node = card.querySelector(selector);
      if (node) return (node.innerText || node.textContent || '').trim();
    }
    for (const node of card.querySelectorAll('p')) {
      if (node.closest('[data-region="response"], [data-region="listing"], .shop2-review-attribution')) continue;
      const text = (node.innerText || node.textContent || '').trim();
      if (text) return text;
    }
    return '';
  }

  function nextReviewUrl(doc, pageUrl) {
    const current = new URL(pageUrl);
    const page = Number(current.searchParams.get('page') || 1);
    const links = [...doc.querySelectorAll('a[href*="/reviews"]')];
    const next = links.find(link => /next page/i.test(link.textContent || link.getAttribute('aria-label') || ''))
      || links.find(link => Number(link.getAttribute('data-page')) === page + 1);
    if (!next?.href || next.getAttribute('aria-disabled') === 'true') return null;
    try {
      const url = new URL(next.href, pageUrl);
      if (!['etsy.com', 'www.etsy.com'].includes(url.hostname)) return null;
      if (!new RegExp(`^${LOCALE_PREFIX}/shop/[A-Za-z0-9_-]+/reviews/?$`, 'i').test(url.pathname)) return null;
      if (shopFromUrl(url.href)?.name.toLowerCase() !== shopFromUrl(pageUrl)?.name.toLowerCase()) return null;
      if (Number(url.searchParams.get('page')) <= page) return null;
      return url.href;
    } catch { return null; }
  }

  function extractReviews(doc, pageUrl) {
    const blocked = accessError(doc);
    if (blocked) return { error: blocked, code: 'ACCESS_BLOCKED' };
    const cards = reviewCards(doc);
    if (!cards.length) {
      if (/\b(?:no reviews|0 reviews|hasn't received any reviews)\b/i.test(doc.body?.innerText || doc.body?.textContent || '')) {
        return { reviews: [], nextUrl: null, pageUrl, descending: true };
      }
      return { error: '未识别到评论卡片；页面结构可能已变化或页面未加载完', code: 'PARSER_ERROR' };
    }
    const reviews = [];
    for (let index = 0; index < cards.length; index++) {
      const card = cards[index];
      const attribution = card.querySelector('.shop2-review-attribution, time, [data-testid*="date"]');
      const date = dateFromText(attribution?.getAttribute('datetime') || attribution?.textContent || card.textContent?.slice(0, 200));
      if (!date) return { error: `第 ${index + 1} 条评论缺少可识别的发布日期`, code: 'PARSER_ERROR' };
      const listingLink = card.querySelector('a[href*="/listing/"]');
      const listing = listingFromUrl(listingLink?.href || '', pageUrl);
      const id = card.getAttribute('data-review-region') || card.getAttribute('data-review-id');
      const text = textOf(card);
      const rating = ratingOf(card);
      reviews.push({
        key: id ? `id:${id}` : `page:${pageUrl}:row:${index + 1}`,
        date, rating, text,
        listingId: listing?.id || null,
        listingUrl: listing?.url || null,
        error: listing ? null : listingLink ? '商品链接格式未识别' : '评论没有商品链接',
      });
    }
    const descending = reviews.every((item, index) => index === 0 || reviews[index - 1].date >= item.date);
    const nextUrl = nextReviewUrl(doc, pageUrl);
    const nextLink = [...doc.querySelectorAll('a')].find(link => /next page/i.test(link.textContent || link.getAttribute('aria-label') || ''));
    if (nextLink?.href && nextLink.getAttribute('aria-disabled') !== 'true' && !nextUrl) {
      return { error: '页面存在“下一页”，但扩展无法识别其链接；为避免漏采已停止', code: 'PARSER_ERROR' };
    }
    return { reviews, nextUrl, pageUrl, descending };
  }

  function bestImageUrl(image) {
    const zoom = image.getAttribute('data-src-zoom-image') || image.getAttribute('data-zoom-image');
    if (zoom) return zoom;
    const srcset = image.getAttribute('srcset') || image.getAttribute('data-srcset');
    if (srcset) {
      const candidates = srcset.split(',').map(item => {
        const [url, size] = item.trim().split(/\s+/);
        return { url, width: Number.parseInt(size, 10) || 0 };
      }).filter(item => item.url);
      candidates.sort((a, b) => b.width - a.width);
      if (candidates[0]) return candidates[0].url;
    }
    return image.getAttribute('data-src') || image.getAttribute('src');
  }

  function safeImageUrl(raw, base) {
    try {
      const url = new URL(raw, base);
      if (url.protocol !== 'https:') return null;
      if (url.hostname !== 'etsystatic.com' && !url.hostname.endsWith('.etsystatic.com')) return null;
      if (url.hostname.startsWith('v.')) return null;
      return url.href;
    } catch { return null; }
  }

  function extractProduct(doc, pageUrl) {
    const blocked = accessError(doc);
    if (blocked) return { error: blocked, code: 'ACCESS_BLOCKED' };
    const listing = listingFromUrl(pageUrl);
    if (!listing) return { error: '不是 Etsy 商品页', code: 'PARSER_ERROR' };
    const visible = (doc.body?.innerText || doc.body?.textContent || '').slice(0, 2000);
    if (/this item is unavailable|sorry, this item is unavailable/i.test(visible)) {
      return { id: listing.id, url: listing.url, title: null, images: [], status: 'unavailable', error: '商品已下架或不可访问' };
    }
    const titleNode = doc.querySelector('h1[data-buy-box-listing-title], h1[data-testid*="listing-title"], h1');
    const title = (titleNode?.innerText || titleNode?.textContent || '').trim();
    if (!title) return { error: '商品页没有可识别的标题', code: 'PARSER_ERROR' };
    const gallery = doc.querySelector('#photos, [data-testid*="listing-images"], [data-testid*="image-gallery"], [data-component="listing-gallery"]');
    if (!gallery) return { id: listing.id, url: listing.url, title, images: [], status: 'no_images', error: '没有可识别的商品图廊' };
    let items = [...gallery.querySelectorAll('[data-carousel-pane]')];
    if (!items.length) items = [...gallery.querySelectorAll('[data-carousel-pagination-item], img')];
    items.sort((a, b) => Number(a.getAttribute('data-index') || 0) - Number(b.getAttribute('data-index') || 0));
    const images = [];
    const seen = new Set();
    for (const item of items) {
      if (item.matches('[data-carousel-thumbnail-video], video') || item.querySelector('video, [data-carousel-thumbnail-video]')) continue;
      const image = item.matches('img') ? item : item.querySelector('img');
      if (!image || /product video/i.test(image.getAttribute('alt') || '')) continue;
      const url = safeImageUrl(bestImageUrl(image), pageUrl);
      if (!url) continue;
      const imageId = item.getAttribute('data-image-id') || image.getAttribute('data-image-id') || url;
      if (seen.has(imageId)) continue;
      seen.add(imageId);
      images.push({ rank: images.length + 1, imageId, url, error: null, path: null });
    }
    return { id: listing.id, url: listing.url, title, images, status: images.length ? 'ok' : 'no_images', error: images.length ? null : '商品图廊没有可用的静态图片' };
  }

  const api = { dateFromText, validDate, shopFromUrl, listingFromUrl, extractReviews, extractProduct, reviewCards };
  globalThis.EtsyExtractor = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
