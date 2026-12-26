(() => {
  "use strict";

  let db, memory, ready;

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function makeBook(data, sample = false) {
    if (!isRecord(data) || Object.keys(data).length !== 2 ||
        !Object.hasOwn(data, "bookname") || !Object.hasOwn(data, "lines")) {
      throw new Error("课本只能包含 bookname 和 lines 两个字段。");
    }
    if (typeof data.bookname !== "string" || !data.bookname.trim()) {
      throw new Error("请填写课本名称。");
    }
    if (!Array.isArray(data.lines) || !data.lines.length) {
      throw new Error("lines 必须是至少包含一句话的数组。");
    }
    const lines = Array.from(data.lines, (line, index) => {
      if (typeof line !== "string" || !line.trim()) {
        throw new Error("第 " + (index + 1) + " 句必须是非空文本。");
      }
      return line.trim();
    });
    const now = Date.now();
    return {
      id: crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-"),
      bookname: data.bookname.trim(), lines, cursor: 0, read: [], scores: {},
      sample, createdAt: now, updatedAt: now
    };
  }

  async function init(sample) {
    if (ready) return ready;
    const firstBook = makeBook(sample, true);
    ready = new Promise((resolve, reject) => {
      const request = indexedDB.open("open-english-library", 1);
      request.onupgradeneeded = event => {
        // 只在建库时放入样书。清空书架后保留空书架。
        if (event.oldVersion === 0) {
          const books = request.result.createObjectStore("books", { keyPath: "id" });
          books.createIndex("bookname", "bookname");
          books.add(firstBook);
        }
      };
      request.onsuccess = () => {
        db = request.result;
        db.onversionchange = () => db.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    }).catch(() => {
      memory = new Map([[firstBook.id, firstBook]]);
    });
    return ready;
  }

  // 读、检查、写均在同一事务内完成，避免多个页面同时导入或覆盖进度。
  async function transact(mode, operation, fallback) {
    if (!ready) throw new Error("请先初始化书架。");
    await ready;
    if (memory) return structuredClone(fallback());
    return new Promise((resolve, reject) => {
      const tx = db.transaction("books", mode);
      let value, failure;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(failure || new Error("书架操作失败，请检查浏览器存储空间。"));
      function read(request, apply) {
        request.onsuccess = () => {
          try {
            value = apply ? apply(request.result) : request.result;
          } catch (error) {
            failure = error;
            tx.abort();
          }
        };
      }
      operation(tx.objectStore("books"), read);
    });
  }

  async function list() {
    const all = await transact("readonly", (books, read) => read(books.getAll()),
      () => Array.from(memory.values()));
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function get(id) {
    return transact("readonly", (books, read) => read(books.get(id)), () => memory.get(id));
  }

  async function add(data) {
    const book = makeBook(data);
    function check(existing) {
      for (const other of existing) {
        if (other.bookname === book.bookname && other.lines.length === book.lines.length &&
            other.lines.every((line, i) => line === book.lines[i])) {
          throw new Error("这本课本已在书架中。");
        }
      }
    }
    return transact("readwrite", (books, read) => {
      read(books.index("bookname").getAll(book.bookname), existing => {
        check(existing);
        books.add(book);
        return book;
      });
    }, () => {
      check(memory.values());
      memory.set(book.id, book);
      return book;
    });
  }

  function changeProgress(book, changes) {
    if (!book) throw new Error("找不到这本课本。");
    if (!isRecord(changes)) throw new Error("进度格式有误。");
    function checkIndex(index) {
      if (!Number.isInteger(index) || index < 0 || index >= book.lines.length) {
        throw new Error("句子序号超出范围。");
      }
    }
    if (changes.reset === true) {
      book.cursor = 0;
      book.read = [];
      book.scores = {};
    } else {
      if (changes.cursor !== undefined) {
        checkIndex(changes.cursor);
        book.cursor = changes.cursor;
      }
      if (changes.mark !== undefined) {
        if (!isRecord(changes.mark) || typeof changes.mark.read !== "boolean") {
          throw new Error("朗读标记格式有误。");
        }
        const { index, read, result } = changes.mark;
        checkIndex(index);
        if (!read) {
          book.read = book.read.filter(i => i !== index);
          delete book.scores[index];
        } else {
          if (!book.read.includes(index)) book.read.push(index);
          if (result !== undefined) {
            if (!isRecord(result) || !Number.isFinite(result.score) ||
                (result.passed !== undefined && typeof result.passed !== "boolean")) {
              throw new Error("朗读评分格式有误。");
            }
            const old = book.scores[index];
            book.scores[index] = {
              ...result,
              attempts: (old?.attempts ?? 0) + 1,
              bestScore: Math.max(result.score, old?.bestScore ?? result.score),
              passed: old?.passed === true || result.passed === true
            };
          }
        }
      }
    }
    book.updatedAt = Date.now();
    return book;
  }

  async function update(id, changes) {
    const patch = structuredClone(changes);
    return transact("readwrite", (books, read) => {
      read(books.get(id), existing => {
        const book = changeProgress(existing, patch);
        books.put(book);
        return book;
      });
    }, () => {
      const book = changeProgress(structuredClone(memory.get(id)), patch);
      memory.set(id, book);
      return book;
    });
  }

  async function remove(id) {
    return transact("readwrite", books => { books.delete(id); }, () => { memory.delete(id); });
  }

  window.library = { init, list, get, add, update, remove, get temporary() { return !!memory; } };
})();
