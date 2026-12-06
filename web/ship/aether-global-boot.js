/* ============================================================================
   Aetherplant Global View Bootstrapper (aether-global-boot.js)
   Auto-wires across melody.html, studio.html, orchestra.html, effects.html,
   library.html, and marketplace.html:
     - Global Cmd+Z / Cmd+Y / Cmd+H Undo/Redo & Crash Recovery (AetherHistory)
     - Global Cmd+K Spotlight Palette, ? Shortcuts, MIDI Learn & Themes (AetherProUX)
     - ?edit_track=<uid> Composer Instrument Round-Trip Save Banner
   ============================================================================ */
(() => {
  'use strict';

  const path = (window.location.pathname || '').split('/').pop() || 'index.html';
  const viewId = path.replace(/\.html$/i, '') || 'main';

  // Skip auto-init on composer.html (composer initializes AetherHistory with full project model directly)
  function captureDomControls() {
    const snap = {};
    document.querySelectorAll('input[id], select[id], textarea[id]').forEach((el) => {
      if (el.type === 'file' || el.type === 'password') return;
      snap[el.id] = el.type === 'checkbox' ? !!el.checked : el.value;
    });
    return snap;
  }

  function restoreDomControls(snap) {
    if (!snap || typeof snap !== 'object') return;
    Object.entries(snap).forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (!el || el.type === 'file') return;
      if (el.type === 'checkbox') {
        if (el.checked !== !!val) {
          el.checked = !!val;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (String(el.value) !== String(val)) {
        el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  }

  function bootGlobalHistory() {
    if (viewId === 'composer' || viewId === 'melody' || !window.AetherHistory?.initView) return;
    let applying = false;
    const applySnap = (snap) => {
      applying = true;
      try {
        restoreDomControls(snap?.controls || snap);
        if (snap && typeof snap.scrollY === 'number') window.scrollTo(0, snap.scrollY);
      } finally { applying = false; }
    };
    const getSnap = () => ({ controls: captureDomControls(), scrollY: window.scrollY || 0 });
    window.AetherHistory.initView({
      viewId,
      getState: getSnap,
      applyState: applySnap,
      serverSync: false,
    });
    if (window.AetherHistory.installExactBackRestore) {
      const br = window.AetherHistory.installExactBackRestore({
        viewId,
        getSnapshot: getSnap,
        applySnapshot: applySnap,
      });
      if (br.restored && br.snapshot) setTimeout(() => applySnap(br.snapshot), 80);
    }
    window.AetherHistory.checkCrashRecovery((recovered) => applySnap(recovered));
    const onControlMutate = (e) => {
      if (applying) return;
      const el = e.target;
      if (!el || !el.id || el.type === 'file') return;
      window.AetherHistory.record(`Edit ${el.id}`, getSnap(), { debounceMs: 350 });
    };
    document.addEventListener('change', onControlMutate, true);
    document.addEventListener('input', (e) => {
      if (e.target && e.target.type === 'range') onControlMutate(e);
    }, true);
  }

  async function bootComposerTrackEditBanner() {
    const params = new URLSearchParams(window.location.search);
    const editTrackUid = params.get('edit_track');
    if (!editTrackUid || !window.AetherSuite?.DawClient) return;
    try {
      const res = await window.AetherSuite.DawClient.getProject('active');
      const proj = res?.project;
      if (!proj || !Array.isArray(proj.tracks)) return;
      const tr = proj.tracks.find((t) => t.uid === editTrackUid);
      if (!tr) return;

      const bar = document.createElement('div');
      bar.style.cssText = 'position:fixed;bottom:14px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;align-items:center;gap:10px;background:rgba(15,23,42,0.96);border:1px solid #eab308;color:#fef08a;padding:8px 14px;border-radius:10px;font-family:ui-monospace,monospace;font-size:11px;box-shadow:0 12px 32px rgba(0,0,0,0.65);';
      bar.innerHTML = `
        <span>🎛 Editing Composer Track: <b>${tr.icon || '🎵'} ${tr.name}</b></span>
        <button id="_agbSaveBack" style="background:#10b981;color:#052e16;border:none;border-radius:6px;padding:5px 10px;font-weight:800;cursor:pointer;font-size:11px">💾 Save Back to Composer →</button>
        <button id="_agbClose" style="background:transparent;color:#94a3b8;border:1px solid #334155;border-radius:6px;padding:4px 8px;cursor:pointer;font-size:11px">✕</button>
      `;
      document.body.appendChild(bar);
      bar.querySelector('#_agbClose').onclick = () => bar.remove();
      bar.querySelector('#_agbSaveBack').onclick = async () => {
        // Capture any active synth/orchestra sliders cleanly onto track before returning
        const cutEl = document.getElementById('fltCutoff') || document.getElementById('cutoff');
        const drvEl = document.getElementById('drive') || document.getElementById('satDrive');
        if (cutEl && +cutEl.value > 20) tr.cutoff = +cutEl.value;
        if (drvEl) tr.drive = Math.min(1, Math.max(0, +drvEl.value));
        await window.AetherSuite.DawClient.saveProject(proj);
        window.location.href = 'composer.html';
      };
    } catch (_) {}
  }

  function init() {
    bootGlobalHistory();
    bootComposerTrackEditBanner();
    if (window.AetherProUX?.enableMidiLearnAll) {
      window.AetherProUX.enableMidiLearnAll(document.body);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    setTimeout(init, 60);
  }
})();
