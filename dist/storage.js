(() => {
  const NAME = 'etsy-review-collector';
  const STORE = 'tasks';

  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function transact(mode, action) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const request = action(transaction.objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        transaction.onerror = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  const api = {
    save: task => transact('readwrite', store => store.put(task)),
    get: id => transact('readonly', store => store.get(id)),
    list: async () => (await transact('readonly', store => store.getAll()))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    remove: id => transact('readwrite', store => store.delete(id)),
  };
  globalThis.EtsyStorage = api;
})();
