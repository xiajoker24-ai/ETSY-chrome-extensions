const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const parser = require('../extractors.js');

test('店铺和商品链接严格规范化', () => {
  assert.deepEqual(parser.shopFromUrl('https://www.etsy.com/shop/MeiShengArt'), {
    name: 'MeiShengArt', url: 'https://www.etsy.com/shop/MeiShengArt',
  });
  assert.equal(parser.shopFromUrl('https://evil.example/shop/MeiShengArt'), null);
  assert.deepEqual(parser.listingFromUrl('/listing/4476309066/name?ref=shop_review'), {
    id: '4476309066', url: 'https://www.etsy.com/listing/4476309066',
  });
  assert.deepEqual(parser.shopFromUrl('https://www.etsy.com/au/shop/MeiShengArt/reviews?page=1'), {
    name: 'MeiShengArt', url: 'https://www.etsy.com/shop/MeiShengArt',
  });
  assert.deepEqual(parser.listingFromUrl('https://www.etsy.com/au/listing/4476309066/name?ref=shop_review'), {
    id: '4476309066', url: 'https://www.etsy.com/listing/4476309066',
  });
});

test('澳大利亚站评论商品链接和下一页均可识别', () => {
  const html = `<ul><li data-review-region="5273469859">
    <p class="shop2-review-attribution">Irina on 16 Nov, 2026</p>
    <span class="stars-svg"><span class="screen-reader-only">5 out of 5 stars</span></span>
    <div class="wt-sem-text-secondary"><p class="prose">Beautiful piece.</p></div>
    <div data-region="listing"><a href="https://www.etsy.com/au/listing/4333670982/abstract-people-painting-colorful?ref=shop_review">Artwork</a></div>
    </li></ul><nav><a href="https://www.etsy.com/au/shop/MeiShengArt/reviews?ref=pagination&amp;page=2" data-page="2"><span>Next page</span></a></nav>`;
  const url = 'https://www.etsy.com/au/shop/MeiShengArt/reviews?ref=pagination&page=1';
  const doc = new JSDOM(html, { url }).window.document;
  const result = parser.extractReviews(doc, url);
  assert.equal(result.error, undefined);
  assert.equal(result.reviews[0].listingId, '4333670982');
  assert.equal(result.reviews[0].listingUrl, 'https://www.etsy.com/listing/4333670982');
  assert.equal(result.nextUrl, 'https://www.etsy.com/au/shop/MeiShengArt/reviews?ref=pagination&page=2');
});

test('评论提取保留评论、日期、评分、商品链接并排除卖家回复', () => {
  const html = `
    <ul data-region="review-list">
      <li data-region="review" data-review-region="5259547767">
        <p class="shop2-review-attribution">Kevin on Nov 12, 2026</p>
        <span class="stars-svg"><span class="screen-reader-only">5 out of 5 stars</span></span>
        <div class="wt-sem-text-secondary"><p class="prose wt-break-word">Great customer experience.</p></div>
        <div data-region="response"><p>Seller response should not be captured.</p></div>
        <div data-region="listing"><a href="/listing/4476309066/martini-cowgirl?ref=shop_review">Martini Cowgirl</a></div>
      </li>
      <li data-region="review" data-review-region="5259547768">
        <p class="shop2-review-attribution">Etsy buyer on Nov 10, 2026</p>
        <span class="stars-svg"><span class="screen-reader-only">4 out of 5 stars</span></span>
        <div class="wt-sem-text-secondary"><p class="prose">Nice piece.</p></div>
        <div data-region="listing"><a href="/listing/4476309066/other-slug">Same product</a></div>
      </li>
    </ul>
    <nav aria-label="Pagination of section"><a href="/shop/MeiShengArt/reviews?ref=pagination&page=2" data-page="2"><span>Next page</span></a></nav>`;
  const doc = new JSDOM(html, { url: 'https://www.etsy.com/shop/MeiShengArt/reviews' }).window.document;
  const result = parser.extractReviews(doc, 'https://www.etsy.com/shop/MeiShengArt/reviews');
  assert.equal(result.error, undefined);
  assert.equal(result.descending, true);
  assert.equal(result.nextUrl, 'https://www.etsy.com/shop/MeiShengArt/reviews?ref=pagination&page=2');
  assert.deepEqual(result.reviews.map(r => [r.key, r.date, r.rating, r.text, r.listingId]), [
    ['id:5259547767', '2026-11-12', 5, 'Great customer experience.', '4476309066'],
    ['id:5259547768', '2026-11-10', 4, 'Nice piece.', '4476309066'],
  ]);
});

test('商品图廊只获取第一张静态主图并跳过视频与评论照片', () => {
  const html = `
    <h1 data-buy-box-listing-title="true">Martini Cowgirl</h1>
    <div id="photos">
      <li data-carousel-pane data-index="0" data-image-id="111"><img src="https://i.etsystatic.com/il_794xN.111.jpg" data-src-zoom-image="https://i.etsystatic.com/il_fullxfull.111.jpg"></li>
      <li data-carousel-pane data-index="1"><video src="https://v.etsystatic.com/video.mp4"></video></li>
      <li data-carousel-pane data-index="2" data-image-id="222"><img src="https://i.etsystatic.com/il_794xN.222.jpg" srcset="https://i.etsystatic.com/il_794xN.222.jpg 794w, https://i.etsystatic.com/il_1588xN.222.jpg 1588w"></li>
    </div>
    <div id="reviews"><img src="https://i.etsystatic.com/review-photo.jpg"></div>`;
  const doc = new JSDOM(html, { url: 'https://www.etsy.com/listing/4476309066/name' }).window.document;
  const result = parser.extractProduct(doc, 'https://www.etsy.com/listing/4476309066/name');
  assert.equal(result.title, 'Martini Cowgirl');
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.images.map(i => [i.rank, i.imageId, i.url]), [
    [1, '111', 'https://i.etsystatic.com/il_fullxfull.111.jpg'],
  ]);
});

test('首个图廊项目是视频时取后面的第一张静态图', () => {
  const html = `<h1>Painting</h1><div id="photos">
    <li data-carousel-pane data-index="0"><video src="https://v.etsystatic.com/video.mp4"></video></li>
    <li data-carousel-pane data-index="1" data-image-id="222"><img src="https://i.etsystatic.com/il_794xN.222.jpg" data-src-zoom-image="https://i.etsystatic.com/il_fullxfull.222.jpg"></li>
    <li data-carousel-pane data-index="2" data-image-id="333"><img src="https://i.etsystatic.com/il_fullxfull.333.jpg"></li>
  </div>`;
  const doc = new JSDOM(html, { url: 'https://www.etsy.com/listing/12345' }).window.document;
  const product = parser.extractProduct(doc, 'https://www.etsy.com/listing/12345');
  assert.deepEqual(product.images.map(image => [image.rank, image.imageId, image.url]), [
    [1, '222', 'https://i.etsystatic.com/il_fullxfull.222.jpg'],
  ]);
});

test('日期与不可访问商品保留明确状态', () => {
  assert.equal(parser.dateFromText('Dafina on 19 Oct, 2026'), '2026-10-19');
  assert.equal(parser.dateFromText('Feb 30, 2026'), null);
  const doc = new JSDOM('<body>This item is unavailable</body>', { url: 'https://www.etsy.com/listing/12345' }).window.document;
  assert.equal(parser.extractProduct(doc, 'https://www.etsy.com/listing/12345').status, 'unavailable');
});
