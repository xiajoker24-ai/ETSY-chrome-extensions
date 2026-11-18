(() => {
  async function showOriginalLanguage() {
    const cards = globalThis.EtsyExtractor.reviewCards(document);
    const buttons = [];
    const pending = item => item.button.isConnected && /see in original language|view original|原文/i.test(item.button.textContent || '');
    for (const [index, card] of cards.entries()) {
      const button = [...card.querySelectorAll('button')].find(node => /see in original language|view original|原文/i.test(node.textContent || ''));
      if (!button) continue;
      const id = card.getAttribute('data-review-region') || card.getAttribute('data-review-id');
      buttons.push({ button, key: id ? `id:${id}` : `page:${location.href}:row:${index + 1}` });
      button.click();
    }
    for (let attempt = 0; attempt < 15 && buttons.some(pending); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    return buttons.filter(pending).map(item => item.key);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'EXTRACT_REVIEWS') {
      showOriginalLanguage()
        .then(failed => {
          const result = globalThis.EtsyExtractor.extractReviews(document, location.href);
          for (const review of result.reviews || []) {
            if (failed.includes(review.key)) review.error = [review.error, '无法切换到原文；保留页面显示文本'].filter(Boolean).join('；');
          }
          sendResponse(result);
        })
        .catch(error => sendResponse({ error: String(error), code: 'PARSER_ERROR' }));
      return true;
    }
    if (message?.type === 'EXTRACT_PRODUCT') {
      try { sendResponse(globalThis.EtsyExtractor.extractProduct(document, location.href)); }
      catch (error) { sendResponse({ error: String(error), code: 'PARSER_ERROR' }); }
    }
    return false;
  });
})();
