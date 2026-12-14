// Older Android WebViews may lack methods used by Foliate and the reading tools.
// Load only in the dedicated APK, before any application modules.
(() => {
  function provide(target, name, value) {
    if (!target[name]) Object.defineProperty(target, name, { configurable: true, writable: true, value });
  }
  provide(String.prototype, 'toWellFormed', function () {
    return this.replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
  });
  provide(crypto, 'randomUUID', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return Array.from(bytes, (byte, index) =>
      ([4, 6, 8, 10].includes(index) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
  });
  provide(Object, 'groupBy', (values, key) => {
    const groups = Object.create(null);
    let index = 0;
    for (const value of values) (groups[key(value, index++)] ??= []).push(value);
    return groups;
  });
  provide(URL, 'parse', (value, base) => {
    try { return new URL(value, base); } catch { return null; }
  });
  provide(Array.prototype, 'at', function (index) {
    const offset = Math.trunc(Number(index)) || 0;
    return this[offset < 0 ? this.length + offset : offset];
  });
  provide(Array.prototype, 'findLastIndex', function (fn, receiver) {
    for (let i = this.length - 1; i >= 0; i--) if (fn.call(receiver, this[i], i, this)) return i;
    return -1;
  });
  provide(Array.prototype, 'findLast', function (fn, receiver) {
    const i = this.findLastIndex(fn, receiver);
    return i < 0 ? undefined : this[i];
  });
  provide(Array.prototype, 'toReversed', function () { return [...this].reverse(); });
  provide(Array.prototype, 'toSorted', function (compare) { return [...this].sort(compare); });
  provide(AbortSignal.prototype, 'throwIfAborted', function () {
    if (this.aborted) throw this.reason || new DOMException('Aborted', 'AbortError');
  });
  provide(AbortSignal, 'timeout', ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
  provide(AbortSignal, 'any', signals => {
    const controller = new AbortController();
    const inputs = Array.from(signals);
    const abort = ({ target }) => {
      for (const input of inputs) input.removeEventListener('abort', abort);
      controller.abort(target.reason);
    };
    for (const target of inputs) {
      if (target.aborted) { abort({ target }); break; }
      target.addEventListener('abort', abort);
    }
    return controller.signal;
  });
})();
