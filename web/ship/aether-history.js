/*!
 * Aetherplant DAW — History, Compression, Snapshots & Crash Recovery Engine
 * Stream 1 (Features 1–20) | Zero-Dependency Browser + Node Module
 * Exposed on `window.AetherHistory` (and `module.exports` in CommonJS).
 */
(function (global) {
  'use strict';

  const IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';
  const DB_NAME = 'AetherHistoryDB';
  const DB_VERSION = 1;
  const STORE_CHECKPOINTS = 'checkpoints';
  const STORE_CRASH = 'crash_recovery';
  const LS_PREFIX = 'aether_history_v1:';
  const LS_CRASH_PREFIX = 'aether_crash_recovery_v1:';
  const LS_CRASH_INDEX = 'aether_crash_recovery_index_v1';
  const DEFAULT_MAX_MEMORY = 150;
  const DEFAULT_AUTOSAVE_MS = 2500;
  const DEFAULT_COMPACT_KEEP = 30;
  const MAX_PEAK_POINTS = 64;
  const LARGE_STRING_REF_THRESHOLD = 4096;
  const KNOWN_VIEWS = ['composer', 'melody', 'studio', 'orchestra', 'effects'];

  // ---------------------------------------------------------------------------
  // Feature Manifest (Features 1–20)
  // ---------------------------------------------------------------------------
  const FEATURES = [
    { id: 1,  name: 'Global Cmd+Z / Ctrl+Z Undo Keyboard Binding',           category: 'History & Recovery', ready: true },
    { id: 2,  name: 'Global Cmd+Y & Cmd+Shift+Z Redo Keyboard Binding',      category: 'History & Recovery', ready: true },
    { id: 3,  name: 'Compact JSON-Patch / Structural Delta Compression',     category: 'History & Recovery', ready: true },
    { id: 4,  name: 'Bounded RAM Ring-Buffer (150 Entries)',                 category: 'History & Recovery', ready: true },
    { id: 5,  name: 'Content-Addressed Audio Sample Reference Deduplication', category: 'History & Recovery', ready: true },
    { id: 6,  name: 'IndexedDB Persistent Checkpoint Store + LS Fallback',   category: 'History & Recovery', ready: true },
    { id: 7,  name: 'Continuous Debounced Auto-Save (2.5s Persist)',         category: 'History & Recovery', ready: true },
    { id: 8,  name: 'Named Version Snapshots / Milestones',                  category: 'History & Recovery', ready: true },
    { id: 9,  name: 'Emergency Crash-Snapshot Saver (onerror/rejection)',    category: 'History & Recovery', ready: true },
    { id: 10, name: 'BeforeUnload & VisibilityChange Dirty-State Flush',     category: 'History & Recovery', ready: true },
    { id: 11, name: 'Auto-Recovery Banner UI (1-Click Restore/Dismiss)',     category: 'History & Recovery', ready: true },
    { id: 12, name: 'Dockable/Floating History & Version Timeline Drawer',   category: 'History & Recovery', ready: true },
    { id: 13, name: 'Branching Safe-Fork Restore (Auto-Backup Head)',        category: 'History & Recovery', ready: true },
    { id: 14, name: 'Per-View Scoped History Stacks (5 DAW Views)',          category: 'History & Recovery', ready: true },
    { id: 15, name: 'Live RAM & Storage Footprint Telemetry',                category: 'History & Recovery', ready: true },
    { id: 16, name: 'Periodic Checkpoint Compaction & Garbage Collection',   category: 'History & Recovery', ready: true },
    { id: 17, name: '.cell/ Server Snapshot Sync (/ops/*_version)',          category: 'History & Recovery', ready: true },
    { id: 18, name: 'Export / Import Full Project History Bundle (.json)',   category: 'History & Recovery', ready: true },
    { id: 19, name: 'Visual Undo/Redo Toast Feedback with Action Counter',   category: 'History & Recovery', ready: true },
    { id: 20, name: 'Transaction Batching (Multi-Step Single Undo)',         category: 'History & Recovery', ready: true },
  ];

  // ---------------------------------------------------------------------------
  // Utility Helpers
  // ---------------------------------------------------------------------------
  function nowMs() {
    return Date.now();
  }

  function uid(prefix) {
    return (prefix || 'ah') + '_' + nowMs().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function isPlainObject(v) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  }

  function isBinaryObject(v) {
    if (!v || typeof v !== 'object') return false;
    if (typeof ArrayBuffer !== 'undefined') {
      if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return true;
    }
    if (typeof AudioBuffer !== 'undefined' && v instanceof AudioBuffer) return true;
    if (typeof Blob !== 'undefined' && v instanceof Blob) return true;
    return false;
  }

  function fnv1aHash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function byteSizeOf(val) {
    if (val === null || val === undefined) return 4;
    if (typeof val === 'string') return val.length * 2;
    try {
      const s = JSON.stringify(val);
      return s ? s.length : 4;
    } catch (_) {
      return 64;
    }
  }

  function estimateRawBytes(val, seen) {
    if (val === null || val === undefined) return 4;
    const t = typeof val;
    if (t === 'boolean') return 5;
    if (t === 'number') return 8;
    if (t === 'string') return val.length + 2;
    if (t !== 'object') return 8;
    if (!seen) seen = new Set();
    if (seen.has(val)) return 16;
    seen.add(val);
    if (isBinaryObject(val)) {
      if (typeof val.byteLength === 'number') return val.byteLength;
      if (typeof val.size === 'number') return val.size;
      if (typeof val.length === 'number' && typeof val.numberOfChannels === 'number') {
        return val.length * val.numberOfChannels * 4;
      }
      return 1024;
    }
    if (Array.isArray(val)) {
      let sum = 2;
      for (let i = 0; i < val.length; i++) sum += estimateRawBytes(val[i], seen) + 1;
      return sum;
    }
    let sum = 2;
    const keys = Object.keys(val);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      sum += k.length + 4 + estimateRawBytes(val[k], seen);
    }
    return sum;
  }

  function formatBytesKB(bytes) {
    return Math.round((Math.max(0, bytes) / 1024) * 100) / 100;
  }

  function formatRelTime(ts) {
    const diff = Math.max(0, Math.floor((nowMs() - ts) / 1000));
    if (diff < 5) return 'just now';
    if (diff < 60) return diff + 's ago';
    const mins = Math.floor(diff / 60);
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    return new Date(ts).toLocaleDateString();
  }

  function formatClock(ts) {
    try {
      return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function downsamplePeaks(arr, maxPoints) {
    const limit = maxPoints || MAX_PEAK_POINTS;
    if (!Array.isArray(arr) || arr.length <= limit) return arr.slice();
    const out = new Array(limit);
    const step = arr.length / limit;
    for (let i = 0; i < limit; i++) {
      const start = Math.floor(i * step);
      const end = Math.max(start + 1, Math.floor((i + 1) * step));
      let peak = 0;
      for (let j = start; j < end && j < arr.length; j++) {
        const v = Number(arr[j]) || 0;
        if (Math.abs(v) > Math.abs(peak)) peak = v;
      }
      out[i] = Math.round(peak * 10000) / 10000;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Feature 5: Content-Addressed Audio Sample Reference Deduplication
  // + Binary Reference Registry (Feature 3 heavy binary stripping)
  // ---------------------------------------------------------------------------
  const sampleRefs = new Map();        // key -> meta
  const sampleContentIndex = new Map(); // contentHash -> key
  const binaryRefs = new Map();        // binId -> binary object (RAM reference)
  const binaryObjToId = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

  function computeSampleSignature(meta) {
    if (meta === null || meta === undefined) return null;
    if (typeof meta === 'string') {
      return 'str:' + meta.length + ':' + fnv1aHash(meta.slice(0, 2048) + '|' + meta.slice(-1024));
    }
    if (isBinaryObject(meta)) {
      const len = meta.byteLength || meta.size || meta.length || 0;
      const ctor = meta.constructor ? meta.constructor.name : 'Bin';
      return 'bin:' + ctor + ':' + len;
    }
    if (typeof meta === 'object') {
      if (typeof meta.hash === 'string' && meta.hash) return 'hash:' + meta.hash;
      if (typeof meta.dataUrl === 'string' && meta.dataUrl.length > 64) {
        return 'data:' + meta.dataUrl.length + ':' + fnv1aHash(meta.dataUrl.slice(0, 2048) + '|' + meta.dataUrl.slice(-1024));
      }
      if (typeof meta.audioData === 'string' && meta.audioData.length > 64) {
        return 'aud:' + meta.audioData.length + ':' + fnv1aHash(meta.audioData.slice(0, 2048) + '|' + meta.audioData.slice(-1024));
      }
      if (typeof meta.url === 'string' && meta.url) {
        return 'url:' + meta.url + ':' + (meta.duration || meta.size || '');
      }
    }
    return null;
  }

  function registerSampleRef(key, meta) {
    // Allow registerSampleRef(meta) auto-keying as well as registerSampleRef(key, meta)
    let resolvedKey = key;
    let resolvedMeta = meta;
    if (resolvedMeta === undefined && resolvedKey && typeof resolvedKey === 'object') {
      resolvedMeta = resolvedKey;
      const sig = computeSampleSignature(resolvedMeta) || ('obj:' + fnv1aHash(JSON.stringify(resolvedMeta)));
      resolvedKey = sampleContentIndex.get(sig) || ('smp_' + fnv1aHash(sig));
    }
    resolvedKey = String(resolvedKey || uid('smp'));
    const sig = computeSampleSignature(resolvedMeta);
    if (sig && !sampleContentIndex.has(sig)) {
      sampleContentIndex.set(sig, resolvedKey);
    }
    sampleRefs.set(resolvedKey, resolvedMeta);
    return { $ref: resolvedKey };
  }

  function resolveSampleRef(key) {
    return sampleRefs.has(key) ? sampleRefs.get(key) : undefined;
  }

  function unregisterSampleRef(key) {
    const existed = sampleRefs.delete(key);
    if (existed) {
      for (const [sig, mappedKey] of sampleContentIndex.entries()) {
        if (mappedKey === key) sampleContentIndex.delete(sig);
      }
    }
    return existed;
  }

  function listSampleRefs() {
    const out = [];
    for (const [k, v] of sampleRefs.entries()) {
      out.push({
        key: k,
        name: v && typeof v === 'object' ? (v.name || v.url || k) : k,
        bytes: estimateRawBytes(v),
      });
    }
    return out;
  }

  function registerBinaryRef(binObj) {
    if (binaryObjToId && binaryObjToId.has(binObj)) {
      const existingId = binaryObjToId.get(binObj);
      if (binaryRefs.has(existingId)) {
        return {
          $binRef: existingId,
          kind: binObj.constructor ? binObj.constructor.name : 'Binary',
          byteLength: binObj.byteLength || binObj.size || (binObj.length ? binObj.length * 4 : 0),
        };
      }
    }
    const id = uid('bin');
    binaryRefs.set(id, binObj);
    if (binaryObjToId) {
      try { binaryObjToId.set(binObj, id); } catch (_) {}
    }
    return {
      $binRef: id,
      kind: binObj.constructor ? binObj.constructor.name : 'Binary',
      byteLength: binObj.byteLength || binObj.size || (binObj.length ? binObj.length * 4 : 0),
    };
  }

  function dehydrateValue(val, keyHint, seen) {
    if (val === null || val === undefined) return val;
    const t = typeof val;
    if (t === 'boolean' || t === 'string') {
      // Automatically content-address huge embedded audio data URLs or base64 blobs
      if (t === 'string' && val.length >= LARGE_STRING_REF_THRESHOLD &&
          (val.startsWith('data:audio/') || val.startsWith('data:application/octet-stream') ||
           keyHint === 'audioData' || keyHint === 'sampleData' || keyHint === 'wavBase64')) {
        const sig = computeSampleSignature(val);
        let refKey = sampleContentIndex.get(sig);
        if (!refKey) {
          refKey = 'smp_' + fnv1aHash(sig);
          registerSampleRef(refKey, val);
        }
        return { $ref: refKey };
      }
      return val;
    }
    if (t === 'number') {
      return Number.isFinite(val) ? val : null;
    }
    if (t === 'function' || t === 'symbol') return undefined;

    if (isBinaryObject(val)) {
      return registerBinaryRef(val);
    }

    if (val instanceof Date) {
      return val.toISOString();
    }

    if (!seen) seen = new Set();
    if (seen.has(val)) return null; // break circular references safely

    if (Array.isArray(val)) {
      // Feature 3: Strip / downsample heavy samplePeaks > 64 points
      if (keyHint && /peaks$/i.test(keyHint) && val.length > MAX_PEAK_POINTS) {
        return downsamplePeaks(val, MAX_PEAK_POINTS);
      }
      seen.add(val);
      const out = new Array(val.length);
      for (let i = 0; i < val.length; i++) {
        const item = dehydrateValue(val[i], null, seen);
        out[i] = item === undefined ? null : item;
      }
      seen.delete(val);
      return out;
    }

    if (typeof val === 'object') {
      // Already a sample ref token
      if (typeof val.$ref === 'string' && Object.keys(val).length === 1) {
        return { $ref: val.$ref };
      }
      // Hydrated sample object carrying $ref back in
      if (typeof val.$ref === 'string' && sampleRefs.has(val.$ref)) {
        return { $ref: val.$ref };
      }
      // Already a binary ref token
      if (typeof val.$binRef === 'string') {
        return { $binRef: val.$binRef, kind: val.kind || 'Binary', byteLength: val.byteLength || 0 };
      }
      // Match against registered content-addressed samples
      const sig = computeSampleSignature(val);
      if (sig && sampleContentIndex.has(sig)) {
        return { $ref: sampleContentIndex.get(sig) };
      }

      seen.add(val);
      const out = {};
      const keys = Object.keys(val);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = dehydrateValue(val[k], k, seen);
        if (v !== undefined) out[k] = v;
      }
      seen.delete(val);
      return out;
    }

    return val;
  }

  function hydrateValue(val) {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (Array.isArray(val)) {
      return val.map(hydrateValue);
    }
    if (typeof val.$ref === 'string' && Object.keys(val).length === 1) {
      if (sampleRefs.has(val.$ref)) {
        const meta = sampleRefs.get(val.$ref);
        if (meta && typeof meta === 'object' && !isBinaryObject(meta) && !Array.isArray(meta)) {
          return Object.assign({}, meta, { $ref: val.$ref });
        }
        return meta;
      }
      return { $ref: val.$ref };
    }
    if (typeof val.$binRef === 'string') {
      if (binaryRefs.has(val.$binRef)) {
        return binaryRefs.get(val.$binRef);
      }
      return { $binRef: val.$binRef, kind: val.kind || 'Binary', byteLength: val.byteLength || 0 };
    }
    const out = {};
    const keys = Object.keys(val);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      out[k] = hydrateValue(val[k]);
    }
    return out;
  }

  function cloneClean(val) {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map(cloneClean);
    const out = {};
    const keys = Object.keys(val);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      out[k] = cloneClean(val[k]);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Feature 3: Compact JSON-Patch / Structural Delta Compression
  // ---------------------------------------------------------------------------
  function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a !== typeof b) return false;
    if (typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (!deepEqual(a[i], b[i])) return false;
      }
      return true;
    }
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (let i = 0; i < ka.length; i++) {
      const k = ka[i];
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }

  function _computeDeltaSanitized(prev, next) {
    if (prev === next) return null;

    if (prev === null || next === null || prev === undefined || next === undefined ||
        typeof prev !== 'object' || typeof next !== 'object') {
      return { __ah: 'set', v: cloneClean(next) };
    }

    const prevArr = Array.isArray(prev);
    const nextArr = Array.isArray(next);
    if (prevArr !== nextArr) {
      return { __ah: 'set', v: cloneClean(next) };
    }

    if (prevArr) {
      const maxLen = Math.max(prev.length, next.length);
      const minLen = Math.min(prev.length, next.length);
      const chg = {};
      let changedCount = 0;
      for (let i = 0; i < next.length; i++) {
        if (i >= prev.length) {
          chg[i] = { __ah: 'set', v: cloneClean(next[i]) };
          changedCount++;
        } else {
          const d = _computeDeltaSanitized(prev[i], next[i]);
          if (d !== null) {
            chg[i] = d;
            changedCount++;
          }
        }
      }
      if (changedCount === 0 && prev.length === next.length) return null;
      // If almost the entire array changed and it is non-trivial, store directly for compactness
      if (next.length > 4 && changedCount > Math.ceil(next.length * 0.8) && minLen === maxLen) {
        const setCandidate = { __ah: 'set', v: cloneClean(next) };
        const arrCandidate = { __ah: 'arr', l: next.length, c: chg };
        return byteSizeOf(setCandidate) < byteSizeOf(arrCandidate) ? setCandidate : arrCandidate;
      }
      return { __ah: 'arr', l: next.length, c: chg };
    }

    // Both plain objects
    const changes = {};
    const deleted = [];
    const prevKeys = Object.keys(prev);
    const nextKeys = Object.keys(next);
    let hasChanges = false;

    for (let i = 0; i < prevKeys.length; i++) {
      const k = prevKeys[i];
      if (!Object.prototype.hasOwnProperty.call(next, k)) {
        deleted.push(k);
        hasChanges = true;
      }
    }
    for (let i = 0; i < nextKeys.length; i++) {
      const k = nextKeys[i];
      if (!Object.prototype.hasOwnProperty.call(prev, k)) {
        changes[k] = { __ah: 'set', v: cloneClean(next[k]) };
        hasChanges = true;
      } else {
        const d = _computeDeltaSanitized(prev[k], next[k]);
        if (d !== null) {
          changes[k] = d;
          hasChanges = true;
        }
      }
    }
    if (!hasChanges) return null;
    const out = { __ah: 'obj' };
    if (Object.keys(changes).length > 0) out.c = changes;
    if (deleted.length > 0) out.d = deleted;
    return out;
  }

  function computeDelta(prev, next) {
    const cleanPrev = dehydrateValue(prev, null, null);
    const cleanNext = dehydrateValue(next, null, null);
    return _computeDeltaSanitized(cleanPrev, cleanNext);
  }

  function _applyDeltaSanitized(base, delta) {
    if (delta === null || delta === undefined) return cloneClean(base);
    if (typeof delta !== 'object' || !delta.__ah) return cloneClean(delta);

    if (delta.__ah === 'set') {
      return cloneClean(delta.v);
    }

    if (delta.__ah === 'arr') {
      const src = Array.isArray(base) ? base : [];
      const out = new Array(delta.l);
      const chg = delta.c || {};
      for (let i = 0; i < delta.l; i++) {
        if (Object.prototype.hasOwnProperty.call(chg, i)) {
          out[i] = _applyDeltaSanitized(i < src.length ? src[i] : undefined, chg[i]);
        } else {
          out[i] = i < src.length ? cloneClean(src[i]) : null;
        }
      }
      return out;
    }

    if (delta.__ah === 'obj') {
      const src = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
      const out = {};
      const deletedSet = new Set(Array.isArray(delta.d) ? delta.d : []);
      const srcKeys = Object.keys(src);
      for (let i = 0; i < srcKeys.length; i++) {
        const k = srcKeys[i];
        if (!deletedSet.has(k)) {
          out[k] = cloneClean(src[k]);
        }
      }
      const changes = delta.c || {};
      const chgKeys = Object.keys(changes);
      for (let i = 0; i < chgKeys.length; i++) {
        const k = chgKeys[i];
        out[k] = _applyDeltaSanitized(src[k], changes[k]);
      }
      return out;
    }

    return cloneClean(base);
  }

  function applyDelta(base, delta, options) {
    const cleanBase = dehydrateValue(base, null, null);
    const result = _applyDeltaSanitized(cleanBase, delta);
    if (options && options.hydrate === false) return result;
    return hydrateValue(result);
  }

  function summarizeDeltaFields(delta, prefix, out, limit) {
    if (!out) out = [];
    if (!limit) limit = 8;
    if (!delta || typeof delta !== 'object' || out.length >= limit) return out;

    if (delta.__ah === 'set') {
      out.push(prefix || 'root');
      return out;
    }
    if (delta.__ah === 'obj') {
      if (delta.c) {
        const keys = Object.keys(delta.c);
        for (let i = 0; i < keys.length && out.length < limit; i++) {
          const k = keys[i];
          const p = prefix ? prefix + '.' + k : k;
          summarizeDeltaFields(delta.c[k], p, out, limit);
        }
      }
      if (delta.d) {
        for (let i = 0; i < delta.d.length && out.length < limit; i++) {
          out.push((prefix ? prefix + '.' : '') + '-' + delta.d[i]);
        }
      }
      return out;
    }
    if (delta.__ah === 'arr') {
      const keys = Object.keys(delta.c || {});
      if (keys.length === 0) {
        out.push((prefix || 'list') + '[' + delta.l + ']');
      } else {
        for (let i = 0; i < keys.length && out.length < limit; i++) {
          const idx = keys[i];
          const p = (prefix || 'list') + '[' + idx + ']';
          summarizeDeltaFields(delta.c[idx], p, out, limit);
        }
      }
      return out;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Feature 6: IndexedDB Persistent Checkpoint Store + localStorage Fallback
  // ---------------------------------------------------------------------------
  let idbPromise = null;
  let idbAvailable = null;

  function hasLocalStorage() {
    if (!IS_BROWSER) return false;
    try {
      if (typeof window.localStorage === 'undefined' || !window.localStorage) return false;
      const k = '__ah_probe__';
      window.localStorage.setItem(k, '1');
      window.localStorage.removeItem(k);
      return true;
    } catch (_) {
      return false;
    }
  }

  const LS_OK = hasLocalStorage();
  const memoryFallbackStore = {
    checkpoints: new Map(),
    crash: new Map(),
  };

  function openDB() {
    if (idbAvailable === false) return Promise.resolve(null);
    if (idbPromise) return idbPromise;
    if (typeof indexedDB === 'undefined' || !indexedDB) {
      idbAvailable = false;
      return Promise.resolve(null);
    }
    idbPromise = new Promise(function (resolve) {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function (e) {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
            const cpStore = db.createObjectStore(STORE_CHECKPOINTS, { keyPath: 'id' });
            cpStore.createIndex('viewId', 'viewId', { unique: false });
            cpStore.createIndex('ts', 'ts', { unique: false });
            cpStore.createIndex('isMilestone', 'isMilestone', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_CRASH)) {
            db.createObjectStore(STORE_CRASH, { keyPath: 'viewId' });
          }
        };
        req.onsuccess = function () {
          idbAvailable = true;
          resolve(req.result);
        };
        req.onerror = function () {
          idbAvailable = false;
          resolve(null);
        };
        req.onblocked = function () {
          idbAvailable = false;
          resolve(null);
        };
      } catch (_) {
        idbAvailable = false;
        resolve(null);
      }
    });
    return idbPromise;
  }

  function lsSafeSet(key, valueStr) {
    if (!LS_OK) return false;
    try {
      localStorage.setItem(key, valueStr);
      return true;
    } catch (_) {
      // Attempt quota recovery by pruning oldest non-milestone localStorage checkpoints
      try {
        const cpKeys = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith(LS_PREFIX + 'cp:')) cpKeys.push(k);
        }
        cpKeys.sort();
        const dropCount = Math.max(1, Math.ceil(cpKeys.length / 3));
        for (let i = 0; i < dropCount && i < cpKeys.length; i++) {
          localStorage.removeItem(cpKeys[i]);
        }
        localStorage.setItem(key, valueStr);
        return true;
      } catch (_2) {
        return false;
      }
    }
  }

  function storagePutCheckpoint(record) {
    memoryFallbackStore.checkpoints.set(record.id, record);
    return openDB().then(function (db) {
      if (db) {
        return new Promise(function (resolve) {
          try {
            const tx = db.transaction(STORE_CHECKPOINTS, 'readwrite');
            tx.objectStore(STORE_CHECKPOINTS).put(record);
            tx.oncomplete = function () { resolve({ ok: true, backend: 'indexeddb' }); };
            tx.onerror = function () {
              const saved = lsSafeSet(LS_PREFIX + 'cp:' + record.id, JSON.stringify(record));
              resolve({ ok: saved, backend: saved ? 'localstorage' : 'memory' });
            };
          } catch (_) {
            const saved = lsSafeSet(LS_PREFIX + 'cp:' + record.id, JSON.stringify(record));
            resolve({ ok: saved, backend: saved ? 'localstorage' : 'memory' });
          }
        });
      }
      const saved = lsSafeSet(LS_PREFIX + 'cp:' + record.id, JSON.stringify(record));
      return { ok: saved, backend: saved ? 'localstorage' : 'memory' };
    });
  }

  function storageListCheckpoints(viewId) {
    return openDB().then(function (db) {
      if (db) {
        return new Promise(function (resolve) {
          try {
            const tx = db.transaction(STORE_CHECKPOINTS, 'readonly');
            const store = tx.objectStore(STORE_CHECKPOINTS);
            const req = viewId ? store.index('viewId').getAll(viewId) : store.getAll();
            req.onsuccess = function () {
              const rows = Array.isArray(req.result) ? req.result : [];
              rows.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
              resolve(rows);
            };
            req.onerror = function () { resolve(lsListCheckpoints(viewId)); };
          } catch (_) {
            resolve(lsListCheckpoints(viewId));
          }
        });
      }
      return lsListCheckpoints(viewId);
    });
  }

  function lsListCheckpoints(viewId) {
    const out = [];
    if (LS_OK) {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LS_PREFIX + 'cp:')) {
          try {
            const rec = JSON.parse(localStorage.getItem(k));
            if (rec && (!viewId || rec.viewId === viewId)) out.push(rec);
          } catch (_) {}
        }
      }
    } else {
      for (const rec of memoryFallbackStore.checkpoints.values()) {
        if (!viewId || rec.viewId === viewId) out.push(rec);
      }
    }
    out.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
    return out;
  }

  function storageDeleteCheckpoint(id) {
    memoryFallbackStore.checkpoints.delete(id);
    if (LS_OK) {
      try { localStorage.removeItem(LS_PREFIX + 'cp:' + id); } catch (_) {}
    }
    return openDB().then(function (db) {
      if (!db) return true;
      return new Promise(function (resolve) {
        try {
          const tx = db.transaction(STORE_CHECKPOINTS, 'readwrite');
          tx.objectStore(STORE_CHECKPOINTS).delete(id);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
        } catch (_) {
          resolve(false);
        }
      });
    });
  }

  function storageSaveCrashSync(viewId, record) {
    memoryFallbackStore.crash.set(viewId, record);
    if (LS_OK) {
      try {
        lsSafeSet(LS_CRASH_PREFIX + viewId, JSON.stringify(record));
        let idx = [];
        try { idx = JSON.parse(localStorage.getItem(LS_CRASH_INDEX) || '[]'); } catch (_) { idx = []; }
        if (!Array.isArray(idx)) idx = [];
        if (idx.indexOf(viewId) === -1) idx.push(viewId);
        lsSafeSet(LS_CRASH_INDEX, JSON.stringify(idx));
      } catch (_) {}
    }
    // Async mirror to IndexedDB crash_recovery store
    openDB().then(function (db) {
      if (!db) return;
      try {
        const tx = db.transaction(STORE_CRASH, 'readwrite');
        tx.objectStore(STORE_CRASH).put(record);
      } catch (_) {}
    });
  }

  function storageLoadCrash(viewId) {
    // Check synchronous localStorage first, then IndexedDB
    let found = null;
    if (LS_OK) {
      const tryRead = function (vid) {
        try {
          const raw = localStorage.getItem(LS_CRASH_PREFIX + vid);
          return raw ? JSON.parse(raw) : null;
        } catch (_) { return null; }
      };
      if (viewId) {
        found = tryRead(viewId);
      } else {
        let idx = [];
        try { idx = JSON.parse(localStorage.getItem(LS_CRASH_INDEX) || '[]'); } catch (_) { idx = []; }
        for (let i = idx.length - 1; i >= 0; i--) {
          const r = tryRead(idx[i]);
          if (r) { found = r; break; }
        }
      }
    } else if (viewId && memoryFallbackStore.crash.has(viewId)) {
      found = memoryFallbackStore.crash.get(viewId);
    }

    return openDB().then(function (db) {
      if (!db) return found;
      return new Promise(function (resolve) {
        try {
          const tx = db.transaction(STORE_CRASH, 'readonly');
          const store = tx.objectStore(STORE_CRASH);
          const req = viewId ? store.get(viewId) : store.getAll();
          req.onsuccess = function () {
            let dbRec = null;
            if (viewId) {
              dbRec = req.result || null;
            } else if (Array.isArray(req.result) && req.result.length > 0) {
              req.result.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
              dbRec = req.result[0];
            }
            if (dbRec && (!found || (dbRec.ts || 0) > (found.ts || 0))) {
              resolve(dbRec);
            } else {
              resolve(found);
            }
          };
          req.onerror = function () { resolve(found); };
        } catch (_) {
          resolve(found);
        }
      });
    });
  }

  function storageClearCrash(viewId) {
    if (viewId) {
      memoryFallbackStore.crash.delete(viewId);
    } else {
      memoryFallbackStore.crash.clear();
    }
    if (LS_OK) {
      try {
        if (viewId) {
          localStorage.removeItem(LS_CRASH_PREFIX + viewId);
          let idx = [];
          try { idx = JSON.parse(localStorage.getItem(LS_CRASH_INDEX) || '[]'); } catch (_) { idx = []; }
          if (Array.isArray(idx)) {
            lsSafeSet(LS_CRASH_INDEX, JSON.stringify(idx.filter(function (x) { return x !== viewId; })));
          }
        } else {
          let idx = [];
          try { idx = JSON.parse(localStorage.getItem(LS_CRASH_INDEX) || '[]'); } catch (_) { idx = []; }
          if (Array.isArray(idx)) {
            idx.forEach(function (v) { localStorage.removeItem(LS_CRASH_PREFIX + v); });
          }
          localStorage.removeItem(LS_CRASH_INDEX);
        }
      } catch (_) {}
    }
    return openDB().then(function (db) {
      if (!db) return true;
      return new Promise(function (resolve) {
        try {
          const tx = db.transaction(STORE_CRASH, 'readwrite');
          const store = tx.objectStore(STORE_CRASH);
          if (viewId) store.delete(viewId); else store.clear();
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
        } catch (_) { resolve(false); }
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Feature 14: Per-View Scoped History Stacks
  // ---------------------------------------------------------------------------
  const views = new Map();
  let activeViewId = 'studio';
  let globalListenersInstalled = false;
  let lastCrashWriteTs = 0;

  function createViewStack(opts) {
    const viewId = String((opts && opts.viewId) || 'studio');
    const maxMemory = Math.max(1, Number(opts && opts.maxMemoryEntries) || DEFAULT_MAX_MEMORY);
    const v = {
      viewId: viewId,
      projectId: (opts && opts.projectId) || ('aether-' + viewId),
      getState: typeof (opts && opts.getState) === 'function' ? opts.getState : null,
      applyState: typeof (opts && opts.applyState) === 'function' ? opts.applyState : null,
      onStatus: typeof (opts && opts.onStatus) === 'function' ? opts.onStatus : null,
      serverSync: Boolean(opts && opts.serverSync),
      serverBaseUrl: (opts && opts.serverBaseUrl) || '',
      maxMemoryEntries: maxMemory,
      autosaveIntervalMs: Number(opts && opts.autosaveIntervalMs) || DEFAULT_AUTOSAVE_MS,

      baseState: null,
      currentState: null,
      hasInitializedState: false,
      undoStack: [],
      redoStack: [],
      milestones: [],
      serverVersions: [],
      checkpointsCount: 0,
      writesSinceCompact: 0,

      // Feature 7: Debounce + Auto-Save state
      pendingDebounceTimer: null,
      pendingDebounceLabel: null,
      pendingDebounceState: null,
      autosaveTimer: null,
      isDirty: false,
      isApplying: false,

      // Feature 20: Transaction Batching state
      batchDepth: 0,
      batchLabel: null,
      batchStartState: null,
      batchWorkingState: null,
      batchSteps: [],
    };

    if (v.getState) {
      try {
        const initS = v.getState();
        if (initS !== undefined) {
          const clean = dehydrateValue(initS, null, null);
          v.baseState = clean;
          v.currentState = cloneClean(clean);
          v.hasInitializedState = true;
        }
      } catch (_) {}
    }

    // Hydrate checkpoint count & persisted milestones asynchronously
    storageListCheckpoints(viewId).then(function (rows) {
      v.checkpointsCount = rows.length;
      const existingIds = new Set(v.milestones.map(function (m) { return m.id; }));
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (r && r.isMilestone && !existingIds.has(r.id)) {
          v.milestones.push(r);
          existingIds.add(r.id);
        }
      }
      v.milestones.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
      refreshDrawerIfOpen();
    });

    return v;
  }

  function getOrCreateView(viewId) {
    const id = String(viewId || activeViewId || 'studio');
    if (!views.has(id)) {
      views.set(id, createViewStack({ viewId: id }));
    }
    return views.get(id);
  }

  function emitStatus(view, payload) {
    if (view && view.onStatus) {
      try { view.onStatus(payload); } catch (_) {}
    }
  }

  function scheduleAutosave(view) {
    view.isDirty = true;
    if (view.autosaveTimer) return;
    view.autosaveTimer = setTimeout(function () {
      view.autosaveTimer = null;
      persistCheckpoint(view, 'Auto-Save', false);
    }, view.autosaveIntervalMs);
  }

  function persistCheckpoint(view, label, isMilestone) {
    if (!view || !view.hasInitializedState) return Promise.resolve(null);
    const snap = cloneClean(view.currentState);
    const sizeBytes = byteSizeOf(snap);
    const record = {
      id: uid(isMilestone ? 'ms' : 'cp'),
      viewId: view.viewId,
      label: label || 'Checkpoint',
      ts: nowMs(),
      isMilestone: Boolean(isMilestone),
      sizeBytes: sizeBytes,
      snapshot: snap,
    };
    view.isDirty = false;
    view.checkpointsCount++;
    view.writesSinceCompact++;

    const p = storagePutCheckpoint(record).then(function (res) {
      if (view.writesSinceCompact >= 15) {
        view.writesSinceCompact = 0;
        compactCheckpoints(view.viewId, { keepRecent: DEFAULT_COMPACT_KEEP });
      }
      refreshDrawerIfOpen();
      return Object.assign({ record: record }, res);
    });
    return p;
  }

  // Internal commit of a single undo step onto the bounded ring buffer
  function _commitRecord(view, label, nextStateRaw, options) {
    const opts = options || {};
    const rawBytes = estimateRawBytes(nextStateRaw);
    const cleanNext = dehydrateValue(nextStateRaw, null, null);

    if (!view.hasInitializedState) {
      view.baseState = cloneClean(cleanNext);
      view.currentState = cloneClean(cleanNext);
      view.hasInitializedState = true;
      if (!opts.recordInitial) {
        scheduleAutosave(view);
        refreshDrawerIfOpen();
        return null;
      }
    }

    const prevClean = view.currentState;
    const forward = _computeDeltaSanitized(prevClean, cleanNext);
    if (forward === null && !opts.force) {
      return null;
    }
    const backward = _computeDeltaSanitized(cleanNext, prevClean);
    const entry = {
      id: uid('st'),
      label: String(label || 'Edit'),
      ts: nowMs(),
      forward: forward,
      backward: backward,
      ramBytes: byteSizeOf(forward) + byteSizeOf(backward) + 64,
      rawBytes: Math.max(rawBytes, byteSizeOf(cleanNext)),
      changedFields: summarizeDeltaFields(forward, '', [], 6),
      batchSteps: opts.batchSteps || null,
    };

    view.undoStack.push(entry);
    view.redoStack.length = 0;
    view.currentState = cloneClean(cleanNext);

    // Feature 4: Bounded RAM Ring-Buffer pruning
    while (view.undoStack.length > view.maxMemoryEntries) {
      const oldest = view.undoStack.shift();
      if (oldest && oldest.forward) {
        view.baseState = _applyDeltaSanitized(view.baseState, oldest.forward);
      }
    }

    scheduleAutosave(view);
    emitStatus(view, {
      type: 'record',
      viewId: view.viewId,
      label: entry.label,
      undoCount: view.undoStack.length,
      redoCount: view.redoStack.length,
    });
    refreshDrawerIfOpen();
    return entry;
  }

  function flushPendingDebounce(view) {
    if (!view) return null;
    if (view.pendingDebounceTimer) {
      clearTimeout(view.pendingDebounceTimer);
      view.pendingDebounceTimer = null;
    }
    if (view.pendingDebounceState !== null) {
      const lbl = view.pendingDebounceLabel;
      const st = view.pendingDebounceState;
      view.pendingDebounceLabel = null;
      view.pendingDebounceState = null;
      return _commitRecord(view, lbl, st);
    }
    return null;
  }

  // Feature 7: Continuous Debounced Auto-Save + Record
  function record(label, stateObj, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    if (view.isApplying && !opts.allowDuringApply) return null;

    let state = stateObj;
    if (state === undefined && view.getState) {
      state = view.getState();
    }
    if (state === undefined) return null;

    // Feature 20: If inside a transaction batch, accumulate without pushing to undoStack
    if (view.batchDepth > 0) {
      view.batchWorkingState = dehydrateValue(state, null, null);
      view.batchSteps.push({ label: String(label || 'Step'), ts: nowMs() });
      view.isDirty = true;
      return { batched: true, depth: view.batchDepth, steps: view.batchSteps.length };
    }

    const debounceMs = Number(opts.debounceMs || 0);
    if (debounceMs > 0) {
      // If a different label is already pending, flush the previous one first
      if (view.pendingDebounceState !== null && view.pendingDebounceLabel !== String(label || 'Edit')) {
        flushPendingDebounce(view);
      }
      view.pendingDebounceLabel = String(label || 'Edit');
      view.pendingDebounceState = state;
      if (view.pendingDebounceTimer) clearTimeout(view.pendingDebounceTimer);
      view.pendingDebounceTimer = setTimeout(function () {
        flushPendingDebounce(view);
      }, debounceMs);
      view.isDirty = true;
      return { debounced: true, label: view.pendingDebounceLabel, debounceMs: debounceMs };
    }

    // Immediate commit: flush any older pending debounced action first
    flushPendingDebounce(view);
    return _commitRecord(view, label, state, opts);
  }

  // Feature 20: Transaction Batching
  function beginBatch(label, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    flushPendingDebounce(view);

    if (view.batchDepth === 0) {
      if (!view.hasInitializedState && view.getState) {
        const s = view.getState();
        if (s !== undefined) {
          const clean = dehydrateValue(s, null, null);
          view.baseState = cloneClean(clean);
          view.currentState = cloneClean(clean);
          view.hasInitializedState = true;
        }
      }
      view.batchLabel = String(label || 'Batch Edit');
      view.batchStartState = cloneClean(view.currentState);
      view.batchWorkingState = cloneClean(view.currentState);
      view.batchSteps = [];
    }
    view.batchDepth++;
    return { viewId: view.viewId, label: view.batchLabel, depth: view.batchDepth };
  }

  function commitBatch(overrideLabel, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    if (view.batchDepth <= 0) return null;
    view.batchDepth--;
    if (view.batchDepth > 0) {
      return { nested: true, depth: view.batchDepth };
    }

    const finalLabel = String(overrideLabel || view.batchLabel || 'Batch Edit');
    let finalState = view.batchWorkingState;
    if (view.getState) {
      try {
        const live = view.getState();
        if (live !== undefined) finalState = live;
      } catch (_) {}
    }
    const steps = view.batchSteps.slice();
    view.batchLabel = null;
    view.batchStartState = null;
    view.batchWorkingState = null;
    view.batchSteps = [];

    const entry = _commitRecord(view, finalLabel, finalState, { batchSteps: steps });
    if (entry && !opts.silent) {
      showToast('⊞ Batch: ' + finalLabel + (steps.length > 1 ? ' (' + steps.length + ' steps)' : ''), 'violet');
    }
    return entry;
  }

  function cancelBatch(options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    if (view.batchDepth <= 0) return false;
    const startState = view.batchStartState;
    const label = view.batchLabel;
    view.batchDepth = 0;
    view.batchLabel = null;
    view.batchStartState = null;
    view.batchWorkingState = null;
    view.batchSteps = [];

    if (startState !== null && startState !== undefined) {
      view.currentState = cloneClean(startState);
      applyToView(view, startState);
    }
    if (!opts.silent) {
      showToast('✕ Cancelled Batch: ' + (label || 'Batch'), 'amber');
    }
    refreshDrawerIfOpen();
    return true;
  }

  function applyToView(view, cleanState) {
    const hydrated = hydrateValue(cleanState);
    if (view.applyState) {
      view.isApplying = true;
      try {
        view.applyState(hydrated);
      } finally {
        view.isApplying = false;
      }
    }
    return hydrated;
  }

  // Feature 1 & 2: Undo / Redo Core
  function undo(options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    flushPendingDebounce(view);
    if (view.undoStack.length === 0) {
      if (!opts.silent) showToast('Nothing to Undo', 'muted');
      return null;
    }

    const entry = view.undoStack.pop();
    view.redoStack.push(entry);
    while (view.redoStack.length > view.maxMemoryEntries) {
      view.redoStack.shift();
    }

    view.currentState = _applyDeltaSanitized(view.currentState, entry.backward);
    const hydrated = applyToView(view, view.currentState);
    scheduleAutosave(view);

    const total = view.undoStack.length + view.redoStack.length;
    const pos = view.undoStack.length;
    if (!opts.silent) {
      showToast('↩ Undo: ' + entry.label + ' (' + pos + '/' + total + ')', 'cyan');
    }
    emitStatus(view, {
      type: 'undo',
      viewId: view.viewId,
      label: entry.label,
      undoCount: view.undoStack.length,
      redoCount: view.redoStack.length,
    });
    refreshDrawerIfOpen();
    return { entry: entry, state: hydrated, undoCount: view.undoStack.length, redoCount: view.redoStack.length };
  }

  function redo(options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    flushPendingDebounce(view);
    if (view.redoStack.length === 0) {
      if (!opts.silent) showToast('Nothing to Redo', 'muted');
      return null;
    }

    const entry = view.redoStack.pop();
    view.undoStack.push(entry);
    view.currentState = _applyDeltaSanitized(view.currentState, entry.forward);
    const hydrated = applyToView(view, view.currentState);
    scheduleAutosave(view);

    const total = view.undoStack.length + view.redoStack.length;
    const pos = view.undoStack.length;
    if (!opts.silent) {
      showToast('↪ Redo: ' + entry.label + ' (' + pos + '/' + total + ')', 'emerald');
    }
    emitStatus(view, {
      type: 'redo',
      viewId: view.viewId,
      label: entry.label,
      undoCount: view.undoStack.length,
      redoCount: view.redoStack.length,
    });
    refreshDrawerIfOpen();
    return { entry: entry, state: hydrated, undoCount: view.undoStack.length, redoCount: view.redoStack.length };
  }

  function canUndo(viewId) {
    const view = getOrCreateView(viewId);
    return view.undoStack.length > 0 || view.pendingDebounceState !== null;
  }

  function canRedo(viewId) {
    const view = getOrCreateView(viewId);
    return view.redoStack.length > 0;
  }

  // Feature 8: Named Version Snapshots / Milestones
  function saveMilestone(label, stateObj, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    flushPendingDebounce(view);

    let sourceState = stateObj;
    if (sourceState === undefined) {
      if (view.getState) {
        try { sourceState = view.getState(); } catch (_) {}
      }
      if (sourceState === undefined) sourceState = view.currentState;
    }

    const clean = dehydrateValue(sourceState, null, null);
    const prevMilestone = view.milestones.length > 0 ? view.milestones[view.milestones.length - 1] : null;
    const deltaFromPrev = prevMilestone ? _computeDeltaSanitized(prevMilestone.snapshot, clean) : null;
    const changedFields = deltaFromPrev ? summarizeDeltaFields(deltaFromPrev, '', [], 8) : ['initial snapshot'];

    const ms = {
      id: uid('ms'),
      viewId: view.viewId,
      label: String(label || ('Milestone ' + (view.milestones.length + 1))),
      ts: nowMs(),
      isoTime: new Date().toISOString(),
      isMilestone: true,
      isAutoBackup: Boolean(opts.isAutoBackup),
      sizeBytes: byteSizeOf(clean),
      rawBytes: estimateRawBytes(sourceState),
      changedFields: changedFields,
      undoIndex: view.undoStack.length,
      snapshot: clean,
    };

    view.milestones.push(ms);
    view.checkpointsCount++;
    storagePutCheckpoint(ms);

    if (!opts.silent) {
      showToast('★ Milestone: ' + ms.label, 'amber');
    }
    emitStatus(view, {
      type: 'milestone',
      viewId: view.viewId,
      milestone: ms,
    });
    refreshDrawerIfOpen();
    return ms;
  }

  // Feature 13: Branching Safe-Fork Restore helper
  function safeForkBackupHead(view, targetCleanState) {
    if (!view || !view.hasInitializedState || view.currentState === null) return null;
    if (targetCleanState !== undefined && deepEqual(view.currentState, targetCleanState)) {
      return null;
    }
    // Avoid duplicating an identical back-to-back auto-backup
    const lastMs = view.milestones.length > 0 ? view.milestones[view.milestones.length - 1] : null;
    if (lastMs && lastMs.isAutoBackup && deepEqual(lastMs.snapshot, view.currentState)) {
      return lastMs;
    }
    return saveMilestone('Auto-backup before restore', view.currentState, {
      viewId: view.viewId,
      isAutoBackup: true,
      silent: true,
    });
  }

  // Jump to any timeline position (0 = baseState, 1..undoStack.length+redoStack.length)
  function jumpTo(targetIndex, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    flushPendingDebounce(view);

    const total = view.undoStack.length + view.redoStack.length;
    const clamped = Math.max(0, Math.min(total, Math.floor(Number(targetIndex) || 0)));
    if (clamped === view.undoStack.length) return hydrateValue(view.currentState);

    // Compute target state before mutating stacks to check safe-fork
    let backup = null;
    if (clamped < view.undoStack.length && opts.safeFork !== false) {
      backup = safeForkBackupHead(view);
    }

    while (view.undoStack.length > clamped) {
      const e = view.undoStack.pop();
      view.redoStack.push(e);
      view.currentState = _applyDeltaSanitized(view.currentState, e.backward);
    }
    while (view.undoStack.length < clamped && view.redoStack.length > 0) {
      const e = view.redoStack.pop();
      view.undoStack.push(e);
      view.currentState = _applyDeltaSanitized(view.currentState, e.forward);
    }

    const hydrated = applyToView(view, view.currentState);
    scheduleAutosave(view);
    if (!opts.silent) {
      const lbl = clamped === 0 ? 'Initial State' : (view.undoStack[clamped - 1].label);
      showToast('⏱ Jumped to: ' + lbl + (backup ? ' (head auto-backed up)' : ''), 'cyan');
    }
    emitStatus(view, {
      type: 'jump',
      viewId: view.viewId,
      index: clamped,
      backupMilestoneId: backup ? backup.id : null,
    });
    refreshDrawerIfOpen();
    return { state: hydrated, index: clamped, backup: backup };
  }

  function restoreMilestone(milestoneId, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    flushPendingDebounce(view);

    const ms = view.milestones.find(function (m) { return m.id === milestoneId; });
    if (!ms) return null;

    // Feature 13: Branching Safe-Fork Restore
    const backup = opts.safeFork !== false ? safeForkBackupHead(view, ms.snapshot) : null;
    _commitRecord(view, 'Restore: ' + ms.label, ms.snapshot, { force: true });
    const hydrated = applyToView(view, ms.snapshot);

    if (!opts.silent) {
      showToast('★ Restored: ' + ms.label + (backup ? ' (auto-backed up head)' : ''), 'amber');
    }
    emitStatus(view, {
      type: 'restore_milestone',
      viewId: view.viewId,
      milestone: ms,
      backup: backup,
    });
    refreshDrawerIfOpen();
    return { milestone: ms, state: hydrated, backup: backup };
  }

  function deleteMilestone(milestoneId, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    const idx = view.milestones.findIndex(function (m) { return m.id === milestoneId; });
    if (idx === -1) return false;
    view.milestones.splice(idx, 1);
    storageDeleteCheckpoint(milestoneId);
    view.checkpointsCount = Math.max(0, view.checkpointsCount - 1);
    refreshDrawerIfOpen();
    return true;
  }

  function listMilestones(viewId) {
    const view = getOrCreateView(viewId);
    return view.milestones.map(function (m) {
      return {
        id: m.id,
        viewId: m.viewId,
        label: m.label,
        ts: m.ts,
        isoTime: m.isoTime,
        sizeBytes: m.sizeBytes,
        changedFields: m.changedFields,
        isAutoBackup: Boolean(m.isAutoBackup),
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Feature 15: Live RAM & Storage Footprint Telemetry
  // ---------------------------------------------------------------------------
  function getMemoryStats(viewId) {
    const view = getOrCreateView(viewId);
    let ramBytes = byteSizeOf(view.baseState) + byteSizeOf(view.currentState);
    let rawBytes = estimateRawBytes(view.baseState) + estimateRawBytes(view.currentState);

    for (let i = 0; i < view.undoStack.length; i++) {
      ramBytes += view.undoStack[i].ramBytes || 0;
      rawBytes += view.undoStack[i].rawBytes || 0;
    }
    for (let i = 0; i < view.redoStack.length; i++) {
      ramBytes += view.redoStack[i].ramBytes || 0;
      rawBytes += view.redoStack[i].rawBytes || 0;
    }
    for (let i = 0; i < view.milestones.length; i++) {
      ramBytes += view.milestones[i].sizeBytes || 0;
      rawBytes += view.milestones[i].rawBytes || view.milestones[i].sizeBytes || 0;
    }

    const compressionPct = rawBytes > 0
      ? Math.max(0, Math.round((1 - ramBytes / rawBytes) * 1000) / 10)
      : 0;

    return {
      viewId: view.viewId,
      undoCount: view.undoStack.length,
      redoCount: view.redoStack.length,
      ramKB: formatBytesKB(ramBytes),
      rawKB: formatBytesKB(rawBytes),
      compressionPct: compressionPct,
      checkpointsCount: view.checkpointsCount,
      milestonesCount: view.milestones.length,
      sampleRefsCount: sampleRefs.size,
      maxMemoryEntries: view.maxMemoryEntries,
    };
  }

  // ---------------------------------------------------------------------------
  // Feature 16: Periodic Checkpoint Compaction & Garbage Collection
  // ---------------------------------------------------------------------------
  function collectLiveBinaryRefIds() {
    const live = new Set();
    function scan(v) {
      if (!v || typeof v !== 'object') return;
      if (typeof v.$binRef === 'string') { live.add(v.$binRef); return; }
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) scan(v[i]);
        return;
      }
      const ks = Object.keys(v);
      for (let i = 0; i < ks.length; i++) scan(v[ks[i]]);
    }
    for (const view of views.values()) {
      scan(view.baseState);
      scan(view.currentState);
      for (let i = 0; i < view.undoStack.length; i++) {
        scan(view.undoStack[i].forward);
        scan(view.undoStack[i].backward);
      }
      for (let i = 0; i < view.redoStack.length; i++) {
        scan(view.redoStack[i].forward);
        scan(view.redoStack[i].backward);
      }
      for (let i = 0; i < view.milestones.length; i++) {
        scan(view.milestones[i].snapshot);
      }
    }
    return live;
  }

  function compactCheckpoints(viewId, options) {
    const opts = options || {};
    const keepRecent = Math.max(1, Number(opts.keepRecent) || DEFAULT_COMPACT_KEEP);
    const targetViewId = viewId || activeViewId;

    // Garbage-collect unreferenced binary refs in RAM
    const liveBinIds = collectLiveBinaryRefIds();
    let prunedBinRefs = 0;
    for (const binId of Array.from(binaryRefs.keys())) {
      if (!liveBinIds.has(binId)) {
        binaryRefs.delete(binId);
        prunedBinRefs++;
      }
    }

    return storageListCheckpoints(targetViewId).then(function (rows) {
      const milestones = [];
      const regular = [];
      for (let i = 0; i < rows.length; i++) {
        if (rows[i] && rows[i].isMilestone) milestones.push(rows[i]);
        else regular.push(rows[i]);
      }

      const toDelete = regular.length > keepRecent
        ? regular.slice(0, regular.length - keepRecent)
        : [];
      let freedBytes = 0;
      const deletions = toDelete.map(function (rec) {
        freedBytes += rec.sizeBytes || byteSizeOf(rec);
        return storageDeleteCheckpoint(rec.id);
      });

      return Promise.all(deletions).then(function () {
        const view = views.get(targetViewId);
        if (view) {
          view.checkpointsCount = milestones.length + (regular.length - toDelete.length);
        }
        refreshDrawerIfOpen();
        return {
          viewId: targetViewId,
          removed: toDelete.length,
          kept: regular.length - toDelete.length,
          milestonesPreserved: milestones.length,
          freedBytes: freedBytes,
          prunedBinRefs: prunedBinRefs,
        };
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Feature 17: .cell/ Server Snapshot Sync
  // ---------------------------------------------------------------------------
  function callCellOp(baseUrl, opName, payload) {
    if (typeof fetch !== 'function') {
      return Promise.resolve({ ok: false, fallback: true, error: 'fetch unavailable' });
    }
    const url = (baseUrl || '').replace(/\/$/, '') + '/ops/' + opName;
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    })
      .then(function (res) {
        return res.json().catch(function () { return { ok: false, status: res.status }; }).then(function (data) {
          if (!res.ok || data.ok === false) {
            return { ok: false, status: res.status, fallback: true, error: data.error || ('HTTP ' + res.status), data: data };
          }
          return Object.assign({ ok: true, fallback: false }, data);
        });
      })
      .catch(function (err) {
        return { ok: false, fallback: true, error: String(err && err.message ? err.message : err) };
      });
  }

  function syncToServer(projectId, label, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    flushPendingDebounce(view);

    const pid = String(projectId || view.projectId || ('aether-' + view.viewId));
    const lbl = String(label || ('Sync ' + formatClock(nowMs())));
    let rawState = opts.state;
    if (rawState === undefined) {
      rawState = view.getState ? view.getState() : view.currentState;
    }
    const cleanState = dehydrateValue(rawState, null, null);
    const sizeBytes = byteSizeOf(cleanState);

    const payload = {
      project_id: pid,
      view_id: view.viewId,
      label: lbl,
      ts: nowMs(),
      size_bytes: sizeBytes,
      state: cleanState,
      sample_refs: listSampleRefs().map(function (r) { return r.key; }),
    };

    return callCellOp(opts.baseUrl || view.serverBaseUrl, 'save_version', payload).then(function (res) {
      if (res.ok) {
        const verId = res.version_id || res.id || uid('srv');
        view.serverVersions.unshift({
          version_id: verId,
          project_id: pid,
          view_id: view.viewId,
          label: lbl,
          ts: payload.ts,
          size_bytes: sizeBytes,
          remote: true,
        });
        if (!opts.silent) showToast('☁ Synced to .cell/: ' + lbl, 'emerald');
        refreshDrawerIfOpen();
        return { ok: true, synced: true, fallback: false, versionId: verId, response: res };
      }
      // Graceful fallback: persist as local milestone so user's snapshot is never lost
      const localMs = saveMilestone('[Local Sync] ' + lbl, cleanState, { viewId: view.viewId, silent: true });
      if (!opts.silent) showToast('⚠ Server op unavailable — saved locally as milestone', 'amber');
      refreshDrawerIfOpen();
      return {
        ok: true,
        synced: false,
        fallback: true,
        versionId: localMs.id,
        error: res.error || 'save_version not available',
      };
    });
  }

  function listServerVersions(projectId, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    const pid = String(projectId || view.projectId || ('aether-' + view.viewId));

    return callCellOp(opts.baseUrl || view.serverBaseUrl, 'list_versions', {
      project_id: pid,
      view_id: view.viewId,
    }).then(function (res) {
      if (res.ok) {
        const versions = Array.isArray(res.versions) ? res.versions : (Array.isArray(res.result) ? res.result : []);
        view.serverVersions = versions;
        refreshDrawerIfOpen();
        return { ok: true, fallback: false, versions: versions };
      }
      // Fallback to local milestones
      const localVersions = view.milestones.map(function (m) {
        return {
          version_id: m.id,
          project_id: pid,
          view_id: view.viewId,
          label: m.label,
          ts: m.ts,
          size_bytes: m.sizeBytes,
          remote: false,
        };
      });
      return { ok: true, fallback: true, versions: localVersions, error: res.error };
    });
  }

  function restoreServerVersion(projectId, versionId, options) {
    const opts = options || {};
    const view = getOrCreateView(opts.viewId);
    const pid = String(projectId || view.projectId || ('aether-' + view.viewId));

    return callCellOp(opts.baseUrl || view.serverBaseUrl, 'restore_version', {
      project_id: pid,
      view_id: view.viewId,
      version_id: versionId,
    }).then(function (res) {
      if (res.ok && res.state !== undefined) {
        const clean = dehydrateValue(res.state, null, null);
        const backup = opts.safeFork !== false ? safeForkBackupHead(view, clean) : null;
        _commitRecord(view, 'Restore Cloud: ' + (res.label || versionId), clean, { force: true });
        const hydrated = applyToView(view, clean);
        if (!opts.silent) showToast('☁ Restored Cloud Version: ' + (res.label || versionId), 'emerald');
        refreshDrawerIfOpen();
        return { ok: true, fallback: false, state: hydrated, backup: backup };
      }
      // Try local milestone fallback
      const local = restoreMilestone(versionId, { viewId: view.viewId, silent: opts.silent });
      if (local) {
        return { ok: true, fallback: true, state: local.state, backup: local.backup };
      }
      return { ok: false, fallback: true, error: res.error || 'version not found' };
    });
  }

  // ---------------------------------------------------------------------------
  // Feature 18: Export / Import Full Project History Bundle (.aether-history.json)
  // ---------------------------------------------------------------------------
  function exportHistoryBundle(viewId) {
    const view = getOrCreateView(viewId);
    flushPendingDebounce(view);

    const exportedRefs = {};
    for (const [k, meta] of sampleRefs.entries()) {
      if (!isBinaryObject(meta)) {
        try {
          JSON.stringify(meta);
          exportedRefs[k] = meta;
        } catch (_) {}
      }
    }

    const bundle = {
      format: 'aether-history-bundle',
      version: 1,
      exportedAt: new Date().toISOString(),
      viewId: view.viewId,
      projectId: view.projectId,
      maxMemoryEntries: view.maxMemoryEntries,
      baseState: view.baseState,
      headState: view.currentState,
      undoStack: view.undoStack,
      redoStack: view.redoStack,
      milestones: view.milestones,
      sampleRefs: exportedRefs,
      telemetry: getMemoryStats(view.viewId),
    };
    return JSON.stringify(bundle, null, 2);
  }

  function downloadHistoryBundle(viewId, filename) {
    const view = getOrCreateView(viewId);
    const jsonText = exportHistoryBundle(view.viewId);
    if (!IS_BROWSER) return jsonText;
    try {
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || ('aether-' + view.viewId + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.aether-history.json');
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        URL.revokeObjectURL(url);
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 100);
      showToast('⬇ Exported .aether-history.json', 'cyan');
    } catch (_) {}
    return jsonText;
  }

  function importHistoryBundle(jsonText, options) {
    const opts = options || {};
    let parsed;
    try {
      parsed = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
    } catch (err) {
      throw new Error('Invalid .aether-history.json: ' + err.message);
    }
    if (!parsed || parsed.format !== 'aether-history-bundle' || parsed.version !== 1) {
      throw new Error('Unsupported Aether history bundle format');
    }

    const targetViewId = opts.viewId || parsed.viewId || activeViewId;
    const view = getOrCreateView(targetViewId);
    flushPendingDebounce(view);

    // Safe-fork current work before overwriting
    const backup = view.hasInitializedState ? safeForkBackupHead(view, parsed.headState) : null;

    if (parsed.sampleRefs && typeof parsed.sampleRefs === 'object') {
      const refKeys = Object.keys(parsed.sampleRefs);
      for (let i = 0; i < refKeys.length; i++) {
        registerSampleRef(refKeys[i], parsed.sampleRefs[refKeys[i]]);
      }
    }

    view.baseState = parsed.baseState !== undefined ? cloneClean(parsed.baseState) : null;
    view.currentState = parsed.headState !== undefined ? cloneClean(parsed.headState) : null;
    view.hasInitializedState = view.currentState !== null;
    view.undoStack = Array.isArray(parsed.undoStack) ? parsed.undoStack.slice(-view.maxMemoryEntries) : [];
    view.redoStack = Array.isArray(parsed.redoStack) ? parsed.redoStack.slice(-view.maxMemoryEntries) : [];

    const importedMilestones = Array.isArray(parsed.milestones) ? parsed.milestones.slice() : [];
    if (backup) importedMilestones.push(backup);
    view.milestones = importedMilestones;

    const hydrated = view.hasInitializedState ? applyToView(view, view.currentState) : null;
    persistCheckpoint(view, 'Imported History Bundle', false);

    if (!opts.silent) {
      showToast('⬆ Imported History (' + view.undoStack.length + ' steps, ' + view.milestones.length + ' milestones)', 'emerald');
    }
    emitStatus(view, {
      type: 'import',
      viewId: view.viewId,
      undoCount: view.undoStack.length,
      milestonesCount: view.milestones.length,
    });
    refreshDrawerIfOpen();
    return {
      ok: true,
      viewId: view.viewId,
      undoCount: view.undoStack.length,
      redoCount: view.redoStack.length,
      milestonesCount: view.milestones.length,
      state: hydrated,
      backup: backup,
    };
  }

  // ---------------------------------------------------------------------------
  // Features 9 & 10: Emergency Crash Saver + BeforeUnload / Visibility Flush
  // ---------------------------------------------------------------------------
  function saveEmergencyRecovery(reason, detail) {
    const now = nowMs();
    if (now - lastCrashWriteTs < 400 && reason === 'error') return;
    lastCrashWriteTs = now;

    for (const view of views.values()) {
      flushPendingDebounce(view);
      let snap = view.currentState;
      if (view.getState) {
        try {
          const live = view.getState();
          if (live !== undefined) snap = dehydrateValue(live, null, null);
        } catch (_) {}
      }
      if (snap === null || snap === undefined) continue;

      const isCrash = reason === 'error' || reason === 'unhandledrejection';
      if (!isCrash && !view.isDirty) continue;

      const rec = {
        viewId: view.viewId,
        projectId: view.projectId,
        reason: reason || 'unclean_exit',
        message: String(detail || ''),
        ts: now,
        isoTime: new Date(now).toISOString(),
        sizeBytes: byteSizeOf(snap),
        undoCount: view.undoStack.length,
        snapshot: snap,
      };
      storageSaveCrashSync(view.viewId, rec);
      view.isDirty = false;
    }
  }

  function installGlobalListeners() {
    if (globalListenersInstalled || !IS_BROWSER) return;
    globalListenersInstalled = true;

    // Features 1, 2 & 12: Keyboard bindings (Cmd/Ctrl+Z, Cmd/Ctrl+Y, Cmd/Ctrl+Shift+Z, Cmd/Ctrl+H)
    window.addEventListener('keydown', function (e) {
      if (!e || e.defaultPrevented) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;

      const target = e.target;
      if (isEditableTarget(target) && !allowsUndoOnTarget(target)) return;

      const key = String(e.key || '').toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (views.size === 0) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        undo();
        return;
      }
      if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        if (views.size === 0) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        redo();
        return;
      }
      if (key === 'h' && !e.shiftKey) {
        if (views.size === 0) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleDrawer();
      }
    }, true);

    // Feature 9: window.onerror & window.onunhandledrejection Emergency Crash-Snapshot Saver
    window.addEventListener('error', function (ev) {
      const msg = (ev && (ev.message || (ev.error && ev.error.message))) || 'Runtime Error';
      saveEmergencyRecovery('error', msg);
    });

    window.addEventListener('unhandledrejection', function (ev) {
      const reason = ev && ev.reason;
      const msg = reason && reason.message ? reason.message : String(reason || 'Unhandled Rejection');
      saveEmergencyRecovery('unhandledrejection', msg);
    });

    // Feature 10: beforeunload & visibilitychange Dirty-State Emergency Flush
    window.addEventListener('beforeunload', function () {
      saveEmergencyRecovery('beforeunload', 'Dirty state flushed before page unload');
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        saveEmergencyRecovery('visibilitychange', 'Tab hidden dirty-state flush');
      }
    });
  }

  function isEditableTarget(el) {
    if (!el || typeof el !== 'object') return false;
    if (el.isContentEditable) return true;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const type = String(el.type || 'text').toLowerCase();
      // Allow Cmd+Z when focus is on audio sliders / toggles / buttons
      if (type === 'range' || type === 'checkbox' || type === 'radio' || type === 'button' || type === 'submit' || type === 'color') {
        return false;
      }
      return true;
    }
    return false;
  }

  function allowsUndoOnTarget(el) {
    if (!el || !el.getAttribute) return false;
    return el.getAttribute('data-allow-undo') === '1';
  }

  // ---------------------------------------------------------------------------
  // UI Styling Injection (Self-Contained Dark Studio Aesthetic)
  // ---------------------------------------------------------------------------
  let stylesInjected = false;

  function ensureStyles() {
    if (stylesInjected || !IS_BROWSER) return;
    stylesInjected = true;
    const style = document.createElement('style');
    style.id = 'aether-history-styles';
    style.textContent = [
      ':root { --ah-bg:#06080d; --ah-panel:#0c1019; --ah-panel2:#121826; --ah-line:#1e2a40; --ah-line-hi:#324668; --ah-text:#e2e8f5; --ah-muted:#7f91ad; --ah-cyan:#38bdf8; --ah-amber:#fbbf24; --ah-emerald:#34d399; --ah-violet:#a78bfa; --ah-rose:#fb7185; --ah-mono:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace; --ah-sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",system-ui,sans-serif; }',
      /* Toast */
      '.ah-toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%) translateY(16px);z-index:100020;display:flex;align-items:center;gap:8px;padding:7px 14px;border-radius:8px;background:rgba(12,16,25,0.94);border:1px solid var(--ah-line-hi);color:var(--ah-text);font-family:var(--ah-mono);font-size:11.5px;box-shadow:0 12px 32px rgba(0,0,0,0.55);backdrop-filter:blur(10px);opacity:0;pointer-events:none;transition:opacity 0.16s ease,transform 0.16s ease;}',
      '.ah-toast.ah-show{opacity:1;transform:translateX(-50%) translateY(0);}',
      '.ah-toast.ah-cyan{border-color:rgba(56,189,248,0.65);color:#bae6fd;}',
      '.ah-toast.ah-emerald{border-color:rgba(52,211,153,0.65);color:#a7f3d0;}',
      '.ah-toast.ah-amber{border-color:rgba(251,191,36,0.65);color:#fde68a;}',
      '.ah-toast.ah-violet{border-color:rgba(167,139,250,0.65);color:#ddd6fe;}',
      '.ah-toast.ah-muted{border-color:var(--ah-line);color:var(--ah-muted);}',
      /* Recovery Banner */
      '.ah-banner{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:100030;display:flex;align-items:center;gap:12px;max-width:92vw;padding:9px 14px;border-radius:9px;background:linear-gradient(180deg,rgba(24,20,12,0.96),rgba(12,16,25,0.97));border:1px solid rgba(251,191,36,0.68);box-shadow:0 14px 36px rgba(0,0,0,0.62);color:var(--ah-text);font-family:var(--ah-sans);font-size:12px;backdrop-filter:blur(12px);}',
      '.ah-banner-dot{width:9px;height:9px;border-radius:50%;background:var(--ah-amber);box-shadow:0 0 10px rgba(251,191,36,0.85);flex-shrink:0;}',
      '.ah-banner-meta{display:flex;flex-direction:column;gap:2px;}',
      '.ah-banner-title{font-weight:700;color:#fde68a;font-size:12px;}',
      '.ah-banner-sub{font-family:var(--ah-mono);font-size:10px;color:var(--ah-muted);}',
      '.ah-banner-actions{display:flex;align-items:center;gap:6px;margin-left:auto;}',
      '.ah-btn{cursor:pointer;font-family:var(--ah-mono);font-size:10.5px;font-weight:600;padding:5px 10px;border-radius:5px;border:1px solid var(--ah-line-hi);background:var(--ah-panel2);color:var(--ah-text);transition:all 0.12s;}',
      '.ah-btn:hover{background:#1b263c;border-color:var(--ah-cyan);}',
      '.ah-btn-primary{background:rgba(56,189,248,0.18);border-color:rgba(56,189,248,0.7);color:#bae6fd;}',
      '.ah-btn-amber{background:rgba(251,191,36,0.18);border-color:rgba(251,191,36,0.75);color:#fde68a;}',
      '.ah-btn-emerald{background:rgba(52,211,153,0.16);border-color:rgba(52,211,153,0.65);color:#a7f3d0;}',
      '.ah-btn-danger{background:rgba(251,113,133,0.14);border-color:rgba(251,113,133,0.6);color:#fecdd3;}',
      '.ah-btn:disabled{opacity:0.42;cursor:not-allowed;}',
      /* History Drawer (Docked & Floating) */
      '.ah-drawer{position:fixed;top:52px;right:10px;bottom:12px;width:368px;max-width:calc(100vw - 20px);z-index:100010;display:flex;flex-direction:column;background:rgba(12,16,25,0.97);border:1px solid var(--ah-line-hi);border-radius:10px;box-shadow:0 18px 48px rgba(0,0,0,0.68);color:var(--ah-text);font-family:var(--ah-sans);font-size:11.5px;backdrop-filter:blur(14px);overflow:hidden;}',
      '.ah-drawer.ah-floating{bottom:auto;height:540px;max-height:calc(100vh - 70px);resize:both;}',
      '.ah-drawer-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;background:linear-gradient(180deg,#131b2e,#0b101b);border-bottom:1px solid var(--ah-line);user-select:none;}',
      '.ah-drawer.ah-floating .ah-drawer-hdr{cursor:move;}',
      '.ah-drawer-title{display:flex;align-items:center;gap:7px;font-family:var(--ah-mono);font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#e0f2fe;}',
      '.ah-pill{font-family:var(--ah-mono);font-size:9.5px;padding:2px 6px;border-radius:4px;border:1px solid rgba(56,189,248,0.45);background:rgba(56,189,248,0.1);color:#bae6fd;}',
      '.ah-hdr-btns{display:flex;align-items:center;gap:4px;}',
      '.ah-icon-btn{cursor:pointer;font-family:var(--ah-mono);font-size:10.5px;padding:3px 7px;border-radius:4px;border:1px solid var(--ah-line);background:var(--ah-panel2);color:var(--ah-text);}',
      '.ah-icon-btn:hover{border-color:var(--ah-cyan);color:#bae6fd;}',
      /* Telemetry Strip */
      '.ah-telemetry{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;padding:8px 10px;background:#080c14;border-bottom:1px solid var(--ah-line);}',
      '.ah-stat{background:var(--ah-panel);border:1px solid var(--ah-line);border-radius:6px;padding:5px 7px;}',
      '.ah-stat-k{font-family:var(--ah-mono);font-size:8.5px;text-transform:uppercase;color:var(--ah-muted);letter-spacing:0.05em;}',
      '.ah-stat-v{font-family:var(--ah-mono);font-size:11.5px;font-weight:700;color:var(--ah-text);margin-top:1px;}',
      '.ah-stat-v.cyan{color:var(--ah-cyan);}',
      '.ah-stat-v.emerald{color:var(--ah-emerald);}',
      '.ah-stat-v.amber{color:var(--ah-amber);}',
      /* Tabs */
      '.ah-tabs{display:flex;gap:4px;padding:7px 10px 0;border-bottom:1px solid var(--ah-line);background:#0a0f1a;}',
      '.ah-tab{cursor:pointer;font-family:var(--ah-mono);font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;padding:6px 9px;border:1px solid transparent;border-bottom:none;border-radius:6px 6px 0 0;background:transparent;color:var(--ah-muted);}',
      '.ah-tab.active{background:var(--ah-panel);border-color:var(--ah-line);color:var(--ah-cyan);margin-bottom:-1px;padding-bottom:7px;}',
      '.ah-body{flex:1;overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:6px;}',
      '.ah-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border-radius:6px;border:1px solid var(--ah-line);background:var(--ah-panel2);cursor:pointer;transition:border-color 0.12s,background 0.12s;}',
      '.ah-row:hover{border-color:var(--ah-line-hi);background:#172136;}',
      '.ah-row.current{border-color:rgba(56,189,248,0.75);background:rgba(56,189,248,0.12);}',
      '.ah-row.future{opacity:0.58;border-style:dashed;}',
      '.ah-row-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;}',
      '.ah-row-lbl{font-weight:600;color:var(--ah-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.ah-row-sub{font-family:var(--ah-mono);font-size:9.5px;color:var(--ah-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.ah-input-row{display:flex;gap:6px;margin-bottom:4px;}',
      '.ah-input{flex:1;padding:6px 8px;border-radius:5px;border:1px solid var(--ah-line-hi);background:#060910;color:var(--ah-text);font-family:var(--ah-mono);font-size:11px;outline:none;}',
      '.ah-input:focus{border-color:var(--ah-cyan);}',
      '.ah-empty{padding:24px 12px;text-align:center;color:var(--ah-muted);font-family:var(--ah-mono);font-size:10.5px;}',
      '.ah-footer{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;background:#080c14;border-top:1px solid var(--ah-line);font-family:var(--ah-mono);font-size:9.5px;color:var(--ah-muted);}',
    ].join('\n');
    document.head.appendChild(style);
  }

  // ---------------------------------------------------------------------------
  // Feature 19: Visual Undo/Redo Toast Feedback
  // ---------------------------------------------------------------------------
  let toastEl = null;
  let toastTimer = null;

  function showToast(message, tone) {
    if (!IS_BROWSER) return;
    ensureStyles();
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'ah-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = String(message || '');
    toastEl.className = 'ah-toast ah-' + (tone || 'cyan') + ' ah-show';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (toastEl) toastEl.classList.remove('ah-show');
    }, 2200);
  }

  // ---------------------------------------------------------------------------
  // Feature 11: Auto-Recovery Banner UI
  // ---------------------------------------------------------------------------
  let activeBannerEl = null;

  function dismissRecoveryBanner(viewId) {
    if (activeBannerEl && activeBannerEl.parentNode) {
      activeBannerEl.parentNode.removeChild(activeBannerEl);
    }
    activeBannerEl = null;
    if (viewId !== undefined) storageClearCrash(viewId);
  }

  function checkCrashRecovery(onRestore, options) {
    const opts = options || {};
    const targetViewId = opts.viewId || activeViewId;
    return storageLoadCrash(targetViewId).then(function (rec) {
      if (!rec || !rec.snapshot) {
        return { found: false, record: null, bannerEl: null };
      }

      if (!IS_BROWSER) {
        return { found: true, record: rec, bannerEl: null };
      }

      ensureStyles();
      dismissRecoveryBanner();

      const banner = document.createElement('div');
      banner.className = 'ah-banner';
      banner.id = 'aether-recovery-banner';

      const reasonLabel = rec.reason === 'error' || rec.reason === 'unhandledrejection'
        ? 'Crash Recovery Snapshot Available'
        : 'Unsaved Session Recovery Available';

      banner.innerHTML =
        '<span class="ah-banner-dot"></span>' +
        '<div class="ah-banner-meta">' +
          '<div class="ah-banner-title">' + escapeHtml(reasonLabel) + '</div>' +
          '<div class="ah-banner-sub">' +
            'View: ' + escapeHtml(rec.viewId) +
            ' · Saved ' + escapeHtml(formatRelTime(rec.ts)) +
            ' (' + escapeHtml(formatClock(rec.ts)) + ')' +
            ' · ' + formatBytesKB(rec.sizeBytes || 0) + ' KB' +
            (rec.message ? ' · ' + escapeHtml(rec.message.slice(0, 60)) : '') +
          '</div>' +
        '</div>' +
        '<div class="ah-banner-actions">' +
          '<button type="button" class="ah-btn ah-btn-amber" data-ah-action="restore">Restore Recovery Snapshot</button>' +
          '<button type="button" class="ah-btn" data-ah-action="dismiss">Dismiss</button>' +
        '</div>';

      const restoreBtn = banner.querySelector('[data-ah-action="restore"]');
      const dismissBtn = banner.querySelector('[data-ah-action="dismiss"]');

      restoreBtn.addEventListener('click', function () {
        const view = getOrCreateView(rec.viewId);
        safeForkBackupHead(view, rec.snapshot);
        _commitRecord(view, 'Crash Recovery Restore', rec.snapshot, { force: true });
        const hydrated = applyToView(view, rec.snapshot);
        if (typeof onRestore === 'function') {
          try { onRestore(hydrated, rec); } catch (_) {}
        }
        dismissRecoveryBanner(rec.viewId);
        showToast('⚡ Restored Crash Recovery Snapshot', 'amber');
      });

      dismissBtn.addEventListener('click', function () {
        dismissRecoveryBanner(rec.viewId);
        showToast('Dismissed recovery snapshot', 'muted');
      });

      document.body.appendChild(banner);
      activeBannerEl = banner;
      return { found: true, record: rec, bannerEl: banner };
    });
  }

  // ---------------------------------------------------------------------------
  // Feature 12: Visual Dockable/Floating History & Version Timeline Drawer
  // ---------------------------------------------------------------------------
  let drawerEl = null;
  let drawerOpen = false;
  let drawerFloating = false;
  let drawerTab = 'timeline'; // 'timeline' | 'milestones' | 'bundle'

  function openDrawer(tab) {
    if (!IS_BROWSER) return null;
    ensureStyles();
    if (tab) drawerTab = tab;
    if (!drawerEl) {
      drawerEl = document.createElement('aside');
      drawerEl.className = 'ah-drawer' + (drawerFloating ? ' ah-floating' : '');
      drawerEl.id = 'aether-history-drawer';
      document.body.appendChild(drawerEl);
      setupDrawerDrag(drawerEl);
    }
    drawerEl.style.display = 'flex';
    drawerOpen = true;
    renderDrawer();
    return drawerEl;
  }

  function closeDrawer() {
    drawerOpen = false;
    if (drawerEl) drawerEl.style.display = 'none';
  }

  function toggleDrawer(tab) {
    if (drawerOpen) {
      closeDrawer();
      return false;
    }
    openDrawer(tab);
    return true;
  }

  function refreshDrawerIfOpen() {
    if (drawerOpen && drawerEl) renderDrawer();
  }

  function setupDrawerDrag(el) {
    let dragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    el.addEventListener('mousedown', function (e) {
      if (!drawerFloating) return;
      const hdr = e.target && e.target.closest ? e.target.closest('.ah-drawer-hdr') : null;
      if (!hdr || (e.target && e.target.closest && e.target.closest('button'))) return;
      dragging = true;
      const rect = el.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      el.style.right = 'auto';
      el.style.left = origLeft + 'px';
      el.style.top = origTop + 'px';
      e.preventDefault();
    });

    window.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      const nx = Math.max(8, Math.min(window.innerWidth - 120, origLeft + (e.clientX - startX)));
      const ny = Math.max(8, Math.min(window.innerHeight - 80, origTop + (e.clientY - startY)));
      el.style.left = nx + 'px';
      el.style.top = ny + 'px';
    });

    window.addEventListener('mouseup', function () {
      dragging = false;
    });
  }

  function renderDrawer() {
    if (!drawerEl) return;
    const view = getOrCreateView(activeViewId);
    const stats = getMemoryStats(view.viewId);

    const viewOptions = Array.from(new Set(KNOWN_VIEWS.concat(Array.from(views.keys()))));
    const viewSelectHtml =
      '<select class="ah-icon-btn" data-ah-view-select style="max-width:92px">' +
      viewOptions.map(function (vid) {
        return '<option value="' + escapeHtml(vid) + '"' + (vid === view.viewId ? ' selected' : '') + '>' + escapeHtml(vid) + '</option>';
      }).join('') +
      '</select>';

    let bodyHtml = '';

    if (drawerTab === 'timeline') {
      const items = [];
      // Build full ordered timeline: Base (0), undoStack (1..u), reversed redoStack (u+1..total)
      const uLen = view.undoStack.length;
      const future = view.redoStack.slice().reverse();

      // Show newest at top for fast DAW scanning
      for (let i = future.length - 1; i >= 0; i--) {
        const idx = uLen + 1 + i;
        const entry = future[i];
        items.push(
          '<div class="ah-row future" data-ah-jump="' + idx + '">' +
            '<div class="ah-row-main">' +
              '<div class="ah-row-lbl">↪ ' + escapeHtml(entry.label) + '</div>' +
              '<div class="ah-row-sub">#' + idx + ' · ' + escapeHtml(formatClock(entry.ts)) +
                (entry.changedFields && entry.changedFields.length ? ' · ' + escapeHtml(entry.changedFields.slice(0, 3).join(', ')) : '') +
              '</div>' +
            '</div>' +
            '<span class="ah-pill">' + formatBytesKB(entry.ramBytes || 0) + ' KB</span>' +
          '</div>'
        );
      }

      for (let i = uLen - 1; i >= 0; i--) {
        const idx = i + 1;
        const entry = view.undoStack[i];
        const isCurrent = idx === uLen;
        items.push(
          '<div class="ah-row' + (isCurrent ? ' current' : '') + '" data-ah-jump="' + idx + '">' +
            '<div class="ah-row-main">' +
              '<div class="ah-row-lbl">' + (isCurrent ? '● ' : '○ ') + escapeHtml(entry.label) + '</div>' +
              '<div class="ah-row-sub">#' + idx + ' · ' + escapeHtml(formatClock(entry.ts)) +
                (entry.batchSteps && entry.batchSteps.length ? ' · batch(' + entry.batchSteps.length + ')' : '') +
                (entry.changedFields && entry.changedFields.length ? ' · ' + escapeHtml(entry.changedFields.slice(0, 3).join(', ')) : '') +
              '</div>' +
            '</div>' +
            '<span class="ah-pill">' + formatBytesKB(entry.ramBytes || 0) + ' KB</span>' +
          '</div>'
        );
      }

      items.push(
        '<div class="ah-row' + (uLen === 0 ? ' current' : '') + '" data-ah-jump="0">' +
          '<div class="ah-row-main">' +
            '<div class="ah-row-lbl">' + (uLen === 0 ? '● ' : '○ ') + 'Initial Base State</div>' +
            '<div class="ah-row-sub">#0 · Baseline snapshot</div>' +
          '</div>' +
          '<span class="ah-pill">BASE</span>' +
        '</div>'
      );

      bodyHtml = items.join('');
    } else if (drawerTab === 'milestones') {
      const formHtml =
        '<div class="ah-input-row">' +
          '<input class="ah-input" type="text" placeholder="Milestone name (e.g. Pre-Mix v1)..." data-ah-ms-input />' +
          '<button type="button" class="ah-btn ah-btn-amber" data-ah-ms-save>★ Save</button>' +
        '</div>';

      if (view.milestones.length === 0) {
        bodyHtml = formHtml + '<div class="ah-empty">No milestones saved yet.<br/>Create a named snapshot above or jump to an older state to trigger Safe-Fork auto-backups.</div>';
      } else {
        const msRows = view.milestones.slice().reverse().map(function (m) {
          return (
            '<div class="ah-row" data-ah-ms-restore="' + escapeHtml(m.id) + '">' +
              '<div class="ah-row-main">' +
                '<div class="ah-row-lbl">' + (m.isAutoBackup ? '🛟 ' : '★ ') + escapeHtml(m.label) + '</div>' +
                '<div class="ah-row-sub">' +
                  escapeHtml(formatRelTime(m.ts)) + ' (' + escapeHtml(formatClock(m.ts)) + ') · ' +
                  formatBytesKB(m.sizeBytes || 0) + ' KB' +
                  (m.changedFields && m.changedFields.length ? ' · ' + escapeHtml(m.changedFields.slice(0, 3).join(', ')) : '') +
                '</div>' +
              '</div>' +
              '<button type="button" class="ah-icon-btn" data-ah-ms-del="' + escapeHtml(m.id) + '" title="Delete milestone">✕</button>' +
            '</div>'
          );
        }).join('');
        bodyHtml = formHtml + msRows;
      }
    } else {
      bodyHtml =
        '<div style="display:flex;flex-direction:column;gap:8px;">' +
          '<div class="ah-stat">' +
            '<div class="ah-stat-k">.cell/ Cloud Snapshot Sync</div>' +
            '<div class="ah-input-row" style="margin-top:6px;">' +
              '<input class="ah-input" type="text" placeholder="Version label..." data-ah-sync-input value="Snapshot ' + escapeHtml(formatClock(nowMs())) + '" />' +
              '<button type="button" class="ah-btn ah-btn-emerald" data-ah-sync-btn>☁ Sync</button>' +
            '</div>' +
            '<div style="display:flex;gap:6px;margin-top:4px;">' +
              '<button type="button" class="ah-btn" data-ah-list-srv>Refresh Cloud Versions</button>' +
              '<button type="button" class="ah-btn" data-ah-compact>Compact & GC</button>' +
            '</div>' +
          '</div>' +
          '<div class="ah-stat">' +
            '<div class="ah-stat-k">Project History Bundle (.aether-history.json)</div>' +
            '<div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">' +
              '<button type="button" class="ah-btn ah-btn-primary" data-ah-export>⬇ Export Bundle</button>' +
              '<button type="button" class="ah-btn" data-ah-import-btn>⬆ Import Bundle</button>' +
              '<input type="file" accept=".json,.aether-history.json" data-ah-import-file style="display:none" />' +
            '</div>' +
          '</div>' +
          '<div class="ah-stat">' +
            '<div class="ah-stat-k">Storage & Deduplication</div>' +
            '<div class="ah-row-sub" style="margin-top:4px;white-space:normal;">' +
              'Backend: ' + (idbAvailable ? 'IndexedDB (AetherHistoryDB)' : (LS_OK ? 'localStorage Fallback' : 'In-Memory')) + '<br/>' +
              'Checkpoints: ' + stats.checkpointsCount + ' · Milestones: ' + stats.milestonesCount + ' · Sample Refs: ' + stats.sampleRefsCount + '<br/>' +
              'RAM: ' + stats.ramKB + ' KB / Raw: ' + stats.rawKB + ' KB (' + stats.compressionPct + '% saved)' +
            '</div>' +
          '</div>' +
          (view.serverVersions.length > 0
            ? view.serverVersions.map(function (sv) {
                return (
                  '<div class="ah-row" data-ah-srv-restore="' + escapeHtml(sv.version_id) + '">' +
                    '<div class="ah-row-main">' +
                      '<div class="ah-row-lbl">☁ ' + escapeHtml(sv.label || sv.version_id) + '</div>' +
                      '<div class="ah-row-sub">' + escapeHtml(sv.ts ? formatRelTime(sv.ts) : '') + ' · ' + formatBytesKB(sv.size_bytes || 0) + ' KB</div>' +
                    '</div>' +
                    '<span class="ah-pill">RESTORE</span>' +
                  '</div>'
                );
              }).join('')
            : '') +
        '</div>';
    }

    drawerEl.innerHTML =
      '<div class="ah-drawer-hdr">' +
        '<div class="ah-drawer-title">⏱ History ' + viewSelectHtml + '</div>' +
        '<div class="ah-hdr-btns">' +
          '<button type="button" class="ah-icon-btn" data-ah-undo title="Undo (Cmd+Z)"' + (canUndo(view.viewId) ? '' : ' disabled') + '>↩</button>' +
          '<button type="button" class="ah-icon-btn" data-ah-redo title="Redo (Cmd+Shift+Z)"' + (canRedo(view.viewId) ? '' : ' disabled') + '>↪</button>' +
          '<button type="button" class="ah-icon-btn" data-ah-float title="Toggle Dock / Float">' + (drawerFloating ? 'Dock' : 'Float') + '</button>' +
          '<button type="button" class="ah-icon-btn" data-ah-close title="Close (Cmd+H)">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="ah-telemetry">' +
        '<div class="ah-stat"><div class="ah-stat-k">Steps</div><div class="ah-stat-v cyan">' + stats.undoCount + '/' + (stats.undoCount + stats.redoCount) + '</div></div>' +
        '<div class="ah-stat"><div class="ah-stat-k">RAM</div><div class="ah-stat-v">' + stats.ramKB + ' KB</div></div>' +
        '<div class="ah-stat"><div class="ah-stat-k">Saved</div><div class="ah-stat-v emerald">' + stats.compressionPct + '%</div></div>' +
        '<div class="ah-stat"><div class="ah-stat-k">Milestones</div><div class="ah-stat-v amber">' + stats.milestonesCount + '</div></div>' +
      '</div>' +
      '<div class="ah-tabs">' +
        '<button type="button" class="ah-tab' + (drawerTab === 'timeline' ? ' active' : '') + '" data-ah-tab="timeline">Timeline</button>' +
        '<button type="button" class="ah-tab' + (drawerTab === 'milestones' ? ' active' : '') + '" data-ah-tab="milestones">Milestones (' + stats.milestonesCount + ')</button>' +
        '<button type="button" class="ah-tab' + (drawerTab === 'bundle' ? ' active' : '') + '" data-ah-tab="bundle">Sync / Bundle</button>' +
      '</div>' +
      '<div class="ah-body">' + bodyHtml + '</div>' +
      '<div class="ah-footer">' +
        '<span>⌘Z Undo · ⌘⇧Z Redo · ⌘H Drawer</span>' +
        '<span>Ring cap: ' + stats.maxMemoryEntries + '</span>' +
      '</div>';

    wireDrawerEvents(view);
  }

  function wireDrawerEvents(view) {
    if (!drawerEl) return;

    const closeBtn = drawerEl.querySelector('[data-ah-close]');
    if (closeBtn) closeBtn.addEventListener('click', closeDrawer);

    const floatBtn = drawerEl.querySelector('[data-ah-float]');
    if (floatBtn) {
      floatBtn.addEventListener('click', function () {
        drawerFloating = !drawerFloating;
        drawerEl.classList.toggle('ah-floating', drawerFloating);
        if (!drawerFloating) {
          drawerEl.style.left = '';
          drawerEl.style.top = '';
          drawerEl.style.right = '';
          drawerEl.style.width = '';
          drawerEl.style.height = '';
        }
        renderDrawer();
      });
    }

    const undoBtn = drawerEl.querySelector('[data-ah-undo]');
    if (undoBtn) undoBtn.addEventListener('click', function () { undo({ viewId: view.viewId }); });

    const redoBtn = drawerEl.querySelector('[data-ah-redo]');
    if (redoBtn) redoBtn.addEventListener('click', function () { redo({ viewId: view.viewId }); });

    const sel = drawerEl.querySelector('[data-ah-view-select]');
    if (sel) {
      sel.addEventListener('change', function () {
        setActiveView(sel.value);
        renderDrawer();
      });
    }

    drawerEl.querySelectorAll('[data-ah-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        drawerTab = btn.getAttribute('data-ah-tab');
        renderDrawer();
      });
    });

    drawerEl.querySelectorAll('[data-ah-jump]').forEach(function (row) {
      row.addEventListener('click', function () {
        const idx = Number(row.getAttribute('data-ah-jump'));
        jumpTo(idx, { viewId: view.viewId });
      });
    });

    const msSaveBtn = drawerEl.querySelector('[data-ah-ms-save]');
    const msInput = drawerEl.querySelector('[data-ah-ms-input]');
    if (msSaveBtn && msInput) {
      const doSave = function () {
        const lbl = msInput.value.trim() || ('Milestone ' + (view.milestones.length + 1));
        saveMilestone(lbl, undefined, { viewId: view.viewId });
        msInput.value = '';
      };
      msSaveBtn.addEventListener('click', doSave);
      msInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') doSave();
      });
    }

    drawerEl.querySelectorAll('[data-ah-ms-restore]').forEach(function (row) {
      row.addEventListener('click', function (e) {
        if (e.target && e.target.getAttribute && e.target.getAttribute('data-ah-ms-del')) return;
        const id = row.getAttribute('data-ah-ms-restore');
        restoreMilestone(id, { viewId: view.viewId });
      });
    });

    drawerEl.querySelectorAll('[data-ah-ms-del]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        deleteMilestone(btn.getAttribute('data-ah-ms-del'), { viewId: view.viewId });
      });
    });

    const syncBtn = drawerEl.querySelector('[data-ah-sync-btn]');
    const syncInput = drawerEl.querySelector('[data-ah-sync-input]');
    if (syncBtn) {
      syncBtn.addEventListener('click', function () {
        const lbl = syncInput ? syncInput.value.trim() : '';
        syncToServer(view.projectId, lbl || undefined, { viewId: view.viewId });
      });
    }

    const listSrvBtn = drawerEl.querySelector('[data-ah-list-srv]');
    if (listSrvBtn) {
      listSrvBtn.addEventListener('click', function () {
        listServerVersions(view.projectId, { viewId: view.viewId }).then(function (r) {
          showToast('Cloud versions: ' + (r.versions ? r.versions.length : 0) + (r.fallback ? ' (local)' : ''), 'cyan');
        });
      });
    }

    const compactBtn = drawerEl.querySelector('[data-ah-compact]');
    if (compactBtn) {
      compactBtn.addEventListener('click', function () {
        compactCheckpoints(view.viewId).then(function (res) {
          showToast('🧹 Compacted: removed ' + res.removed + ' old checkpoints', 'emerald');
        });
      });
    }

    const exportBtn = drawerEl.querySelector('[data-ah-export]');
    if (exportBtn) {
      exportBtn.addEventListener('click', function () {
        downloadHistoryBundle(view.viewId);
      });
    }

    const importBtn = drawerEl.querySelector('[data-ah-import-btn]');
    const importFile = drawerEl.querySelector('[data-ah-import-file]');
    if (importBtn && importFile) {
      importBtn.addEventListener('click', function () { importFile.click(); });
      importFile.addEventListener('change', function () {
        const file = importFile.files && importFile.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function () {
          try {
            importHistoryBundle(String(reader.result || ''), { viewId: view.viewId });
          } catch (err) {
            showToast('✕ Import failed: ' + err.message, 'amber');
          }
        };
        reader.readAsText(file);
      });
    }

    drawerEl.querySelectorAll('[data-ah-srv-restore]').forEach(function (row) {
      row.addEventListener('click', function () {
        const vid = row.getAttribute('data-ah-srv-restore');
        restoreServerVersion(view.projectId, vid, { viewId: view.viewId });
      });
    });
  }

  // ---------------------------------------------------------------------------
  // View Initialization & Public API
  // ---------------------------------------------------------------------------
  function setActiveView(viewId) {
    const id = String(viewId || 'studio');
    getOrCreateView(id);
    activeViewId = id;
    refreshDrawerIfOpen();
    return id;
  }

  function initView(config) {
    const opts = config || {};
    const viewId = String(opts.viewId || 'studio');
    const existing = views.get(viewId);
    let view;
    if (existing) {
      if (typeof opts.getState === 'function') existing.getState = opts.getState;
      if (typeof opts.applyState === 'function') existing.applyState = opts.applyState;
      if (typeof opts.onStatus === 'function') existing.onStatus = opts.onStatus;
      if (opts.serverSync !== undefined) existing.serverSync = Boolean(opts.serverSync);
      if (opts.serverBaseUrl !== undefined) existing.serverBaseUrl = opts.serverBaseUrl;
      if (opts.projectId) existing.projectId = opts.projectId;
      if (opts.maxMemoryEntries) existing.maxMemoryEntries = Math.max(1, Number(opts.maxMemoryEntries));
      if (!existing.hasInitializedState && existing.getState) {
        try {
          const s = existing.getState();
          if (s !== undefined) {
            existing.baseState = dehydrateValue(s, null, null);
            existing.currentState = cloneClean(existing.baseState);
            existing.hasInitializedState = true;
          }
        } catch (_) {}
      }
      view = existing;
    } else {
      view = createViewStack(opts);
      views.set(viewId, view);
    }

    activeViewId = viewId;
    installGlobalListeners();
    refreshDrawerIfOpen();

    // Return a convenient view-scoped facade
    return {
      viewId: viewId,
      record: function (label, stateObj, o) { return record(label, stateObj, Object.assign({}, o, { viewId: viewId })); },
      undo: function (o) { return undo(Object.assign({}, o, { viewId: viewId })); },
      redo: function (o) { return redo(Object.assign({}, o, { viewId: viewId })); },
      canUndo: function () { return canUndo(viewId); },
      canRedo: function () { return canRedo(viewId); },
      jumpTo: function (idx, o) { return jumpTo(idx, Object.assign({}, o, { viewId: viewId })); },
      saveMilestone: function (label, stateObj, o) { return saveMilestone(label, stateObj, Object.assign({}, o, { viewId: viewId })); },
      restoreMilestone: function (id, o) { return restoreMilestone(id, Object.assign({}, o, { viewId: viewId })); },
      deleteMilestone: function (id) { return deleteMilestone(id, { viewId: viewId }); },
      listMilestones: function () { return listMilestones(viewId); },
      beginBatch: function (label) { return beginBatch(label, { viewId: viewId }); },
      commitBatch: function (label, o) { return commitBatch(label, Object.assign({}, o, { viewId: viewId })); },
      cancelBatch: function (o) { return cancelBatch(Object.assign({}, o, { viewId: viewId })); },
      getMemoryStats: function () { return getMemoryStats(viewId); },
      compactCheckpoints: function (o) { return compactCheckpoints(viewId, o); },
      syncToServer: function (pid, label, o) { return syncToServer(pid || view.projectId, label, Object.assign({}, o, { viewId: viewId })); },
      listServerVersions: function (pid, o) { return listServerVersions(pid || view.projectId, Object.assign({}, o, { viewId: viewId })); },
      restoreServerVersion: function (pid, verId, o) { return restoreServerVersion(pid || view.projectId, verId, Object.assign({}, o, { viewId: viewId })); },
      exportHistoryBundle: function () { return exportHistoryBundle(viewId); },
      downloadHistoryBundle: function (fname) { return downloadHistoryBundle(viewId, fname); },
      importHistoryBundle: function (jsonText, o) { return importHistoryBundle(jsonText, Object.assign({}, o, { viewId: viewId })); },
      checkCrashRecovery: function (onRestore) { return checkCrashRecovery(onRestore, { viewId: viewId }); },
      flush: function () { flushPendingDebounce(view); return persistCheckpoint(view, 'Manual Flush', false); },
      openDrawer: function (tab) { setActiveView(viewId); return openDrawer(tab); },
      closeDrawer: closeDrawer,
      toggleDrawer: function (tab) { setActiveView(viewId); return toggleDrawer(tab); },
    };
  }

  function resetView(viewId) {
    const id = String(viewId || activeViewId || 'studio');
    const existing = views.get(id);
    if (existing) {
      if (existing.pendingDebounceTimer) clearTimeout(existing.pendingDebounceTimer);
      if (existing.autosaveTimer) clearTimeout(existing.autosaveTimer);
      views.delete(id);
    }
    refreshDrawerIfOpen();
  }

  function getTimeline(viewId) {
    const view = getOrCreateView(viewId);
    return {
      viewId: view.viewId,
      currentIndex: view.undoStack.length,
      undoStack: view.undoStack.map(function (e, i) {
        return { index: i + 1, id: e.id, label: e.label, ts: e.ts, ramBytes: e.ramBytes, changedFields: e.changedFields };
      }),
      redoStack: view.redoStack.slice().reverse().map(function (e, i) {
        return { index: view.undoStack.length + 1 + i, id: e.id, label: e.label, ts: e.ts, ramBytes: e.ramBytes, changedFields: e.changedFields };
      }),
      milestones: listMilestones(view.viewId),
    };
  }

  // Install global keyboard & crash listeners immediately when loaded in browser
  if (IS_BROWSER) {
    installGlobalListeners();
  }

  // Exact Browser Back-Button State Restoration (persists pre-exit snapshot across Chrome Back/Forward!)
  const NAV_SNAP_PREFIX = 'harmony_exact_nav_v1:';
  function isBackForwardNav() {
    if (!IS_BROWSER) return false;
    try {
      const entries = performance.getEntriesByType && performance.getEntriesByType('navigation');
      if (entries && entries[0] && entries[0].type === 'back_forward') return true;
      if (performance.navigation && performance.navigation.type === 2) return true;
    } catch (_) {}
    return false;
  }
  function saveExactNavSnapshot(viewId, snapshot) {
    if (!IS_BROWSER || !viewId || !snapshot) return false;
    try {
      const key = NAV_SNAP_PREFIX + viewId + ':' + (window.location.search || '');
      const latestKey = NAV_SNAP_PREFIX + viewId + ':latest';
      const payload = JSON.stringify({ ts: Date.now(), url: window.location.href, snapshot });
      sessionStorage.setItem(key, payload);
      sessionStorage.setItem(latestKey, payload);
      return true;
    } catch (_) { return false; }
  }
  function loadExactNavSnapshot(viewId) {
    if (!IS_BROWSER || !viewId) return null;
    try {
      const key = NAV_SNAP_PREFIX + viewId + ':' + (window.location.search || '');
      const raw = sessionStorage.getItem(key) || sessionStorage.getItem(NAV_SNAP_PREFIX + viewId + ':latest');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.snapshot ? parsed : null;
    } catch (_) { return null; }
  }
  function installExactBackRestore(opts) {
    if (!IS_BROWSER || !opts || !opts.viewId) return { restored: false };
    const viewId = opts.viewId;
    const saveNow = () => {
      try {
        const snap = typeof opts.getSnapshot === 'function' ? opts.getSnapshot() : null;
        if (snap) saveExactNavSnapshot(viewId, snap);
      } catch (_) {}
    };
    let _justApplied = false;
    window.addEventListener('pagehide', saveNow);
    window.addEventListener('beforeunload', saveNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveNow();
    });
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (a && !a.target) saveNow();
    }, true);
    window.addEventListener('pageshow', (e) => {
      if (_justApplied) return;
      if (e.persisted || isBackForwardNav()) {
        const rec = loadExactNavSnapshot(viewId);
        if (rec && rec.snapshot && typeof opts.applySnapshot === 'function') {
          _justApplied = true;
          setTimeout(() => { _justApplied = false; }, 120);
          opts.applySnapshot(rec.snapshot);
        }
      }
    });
    if (isBackForwardNav()) {
      const rec = loadExactNavSnapshot(viewId);
      if (rec && rec.snapshot && typeof opts.applySnapshot === 'function') {
        if (opts.autoApply !== false) {
          _justApplied = true;
          setTimeout(() => { _justApplied = false; }, 120);
          try { opts.applySnapshot(rec.snapshot); } catch (_) {}
        }
        return { restored: true, snapshot: rec.snapshot, saveNow };
      }
    }
    return { restored: false, snapshot: null, saveNow };
  }

  const AetherHistory = {
    VERSION: '1.0.0',
    FEATURES: FEATURES,
    KNOWN_VIEWS: KNOWN_VIEWS.slice(),
    MAX_MEMORY_ENTRIES: DEFAULT_MAX_MEMORY,

    // View & stack lifecycle
    initView: initView,
    setActiveView: setActiveView,
    getActiveView: function () { return activeViewId; },
    resetView: resetView,
    getTimeline: getTimeline,

    // Core undo/redo & recording
    record: record,
    undo: undo,
    redo: redo,
    canUndo: canUndo,
    canRedo: canRedo,
    jumpTo: jumpTo,
    flushPending: function (viewId) { return flushPendingDebounce(getOrCreateView(viewId)); },

    // Transaction batching (Feature 20)
    beginBatch: beginBatch,
    commitBatch: commitBatch,
    cancelBatch: cancelBatch,

    // Delta compression (Feature 3)
    computeDelta: computeDelta,
    applyDelta: applyDelta,
    summarizeDeltaFields: summarizeDeltaFields,
    downsamplePeaks: downsamplePeaks,

    // Sample reference deduplication (Feature 5)
    registerSampleRef: registerSampleRef,
    resolveSampleRef: resolveSampleRef,
    unregisterSampleRef: unregisterSampleRef,
    listSampleRefs: listSampleRefs,
    dehydrateValue: function (v) { return dehydrateValue(v, null, null); },
    hydrateValue: hydrateValue,

    // Named milestones & safe-fork restore (Features 8, 13)
    saveMilestone: saveMilestone,
    restoreMilestone: restoreMilestone,
    deleteMilestone: deleteMilestone,
    listMilestones: listMilestones,

    // Telemetry & GC compaction (Features 15, 16)
    getMemoryStats: getMemoryStats,
    compactCheckpoints: compactCheckpoints,

    // Server sync (Feature 17)
    syncToServer: syncToServer,
    listServerVersions: listServerVersions,
    restoreServerVersion: restoreServerVersion,

    // Export / Import bundle (Feature 18)
    exportHistoryBundle: exportHistoryBundle,
    downloadHistoryBundle: downloadHistoryBundle,
    importHistoryBundle: importHistoryBundle,

    // Crash recovery, Exact Back-Button Restore & UI (Features 9, 10, 11, 12, 19)
    saveEmergencyRecovery: saveEmergencyRecovery,
    checkCrashRecovery: checkCrashRecovery,
    clearCrashRecovery: storageClearCrash,
    isBackForwardNav: isBackForwardNav,
    saveExactNavSnapshot: saveExactNavSnapshot,
    loadExactNavSnapshot: loadExactNavSnapshot,
    installExactBackRestore: installExactBackRestore,
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    toggleDrawer: toggleDrawer,
    showToast: showToast,
  };

  if (global) {
    global.AetherHistory = AetherHistory;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = AetherHistory;
  }
})(typeof window !== 'undefined' ? window : globalThis);
