(function installRemoteSettingsPanel() {
  if (window.__witnessRemotePanelInstalled) return;
  window.__witnessRemotePanelInstalled = true;

  const STYLE_ID = "witness-remote-settings-style";
  const PAGE_ID = "witness-remote-settings";
  const NAV_ATTR = "data-wr-nav-group";
  const POLL_MS = 5000;
  const COPY_FEEDBACK_MS = 1800;

  const ICONS = {
    radio:
      '<svg class="wr-icon wr-nav-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/></svg>',
    smartphone:
      '<svg class="wr-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/></svg>',
    globe:
      '<svg class="wr-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>',
    qr:
      '<svg class="wr-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/></svg>',
    copy:
      '<svg class="wr-icon wr-icon-copy" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    check:
      '<svg class="wr-icon wr-icon-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    x:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    alert:
      '<svg class="wr-icon wr-alert-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>',
  };

  const CSS = `
    [data-wr-nav-scroll="true"] { display: flex; flex-direction: column; }
    [data-wr-nav-scroll="true"] > [data-wr-group="preferences"] { order: 10; }
    [data-wr-nav-scroll="true"] > [data-wr-group="model"] { order: 20; }
    [data-wr-nav-scroll="true"] > .wr-nav-group { order: 30; }
    [data-wr-nav-scroll="true"] > [data-wr-group="archive"] { order: 40; }
    [data-wr-nav-scroll="true"] > p { order: 50; }

    .wr-nav-label {
      padding: 8px 8px 4px;
      color: var(--color-muted);
      font-size: var(--font-size-caption);
      line-height: 1.5;
    }
    .wr-nav-button {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      height: 32px;
      padding: 0 10px;
      border: 0;
      border-radius: var(--radius-control);
      background: transparent;
      color: var(--color-secondary);
      font: inherit;
      font-size: var(--font-size-body);
      text-align: left;
      cursor: pointer;
      transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease;
    }
    .wr-nav-button:hover { background: var(--color-hover); color: var(--color-primary); }
    .wr-nav-button[aria-current="true"] {
      background: var(--color-hover);
      color: var(--color-primary);
      font-weight: 500;
    }
    .wr-nav-button .wr-nav-icon { color: var(--color-muted); flex: 0 0 auto; }
    .wr-nav-button:hover .wr-nav-icon,
    .wr-nav-button[aria-current="true"] .wr-nav-icon { color: var(--color-primary); }
    .wr-nav-button .wr-nav-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wr-nav-dot {
      flex: 0 0 auto;
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--dot-completed);
    }
    .wr-nav-dot[data-tone="online"] { background: var(--dot-running); }
    .wr-nav-dot[data-tone="starting"] { background: var(--dot-approval); }
    .wr-nav-dot[data-tone="error"] { background: var(--dot-failed); }
    .wr-nav-dot[data-tone="loading"] { background: var(--dot-archived); animation: wr-pulse 1.4s ease-in-out infinite; }

    [data-wr-remote-active="true"] nav .mb-3:not(.wr-nav-group) button {
      background: transparent !important;
      color: var(--color-secondary) !important;
      font-weight: 400 !important;
    }
    [data-wr-remote-active="true"] nav .mb-3:not(.wr-nav-group) button svg { color: var(--color-muted) !important; }
    [data-wr-remote-active="true"] nav .mb-3:not(.wr-nav-group) button:hover {
      background: var(--color-hover) !important;
      color: var(--color-primary) !important;
    }
    [data-wr-remote-active="true"] nav .mb-3:not(.wr-nav-group) button:hover svg { color: var(--color-primary) !important; }

    [data-wr-content-col][data-wr-mode="remote"] > :not(#${PAGE_ID}) { display: none !important; }

    .wr-page {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-height: 0;
      min-width: 0;
      color: var(--color-primary);
      background: var(--color-canvas);
    }
    .wr-page[hidden] { display: none !important; }
    .wr-page [hidden] { display: none !important; }
    .wr-header {
      -webkit-app-region: drag;
      display: flex;
      flex-shrink: 0;
      align-items: center;
      gap: 12px;
      padding: 20px 144px 8px 32px;
    }
    .wr-title {
      margin: 0;
      font-size: var(--font-size-section);
      font-weight: 600;
      line-height: var(--line-height-normal);
    }
    .wr-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 0 32px 48px;
    }
    .wr-main { width: 100%; max-width: 768px; }
    .wr-alert {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 8px;
      padding: 10px 12px;
      border: 1px solid color-mix(in srgb, var(--color-danger) 38%, transparent);
      border-radius: var(--radius-block);
      background: color-mix(in srgb, var(--color-danger) 10%, transparent);
      color: var(--color-secondary);
      font-size: var(--font-size-meta);
      line-height: 1.45;
    }
    .wr-alert-icon { flex: 0 0 auto; color: var(--color-danger); }
    .wr-alert-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .wr-alert + .wr-section { margin-top: 16px; }

    .wr-section { margin-top: 28px; }
    .wr-section:first-of-type { margin-top: 8px; }
    .wr-section-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 10px; }
    .wr-section-title { margin: 0 0 10px; font-size: var(--font-size-body); font-weight: 600; line-height: var(--line-height-normal); }
    .wr-section-head .wr-section-title { margin-bottom: 0; }
    .wr-section-meta { margin-left: auto; color: var(--color-muted); font-size: var(--font-size-caption); font-variant-numeric: tabular-nums; }

    .wr-card {
      overflow: hidden;
      border: 1px solid var(--color-line);
      border-radius: var(--radius-block);
      background: var(--color-elevated);
    }
    .wr-row { display: flex; align-items: center; gap: 16px; padding: 14px 16px; }
    .wr-row + .wr-row { border-top: 1px solid var(--color-line); }
    .wr-row-text { display: block; flex: 1; min-width: 0; }
    .wr-row-label {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--color-primary);
      font-size: var(--font-size-body);
      font-weight: 500;
      line-height: 1.5;
    }
    .wr-row-label .wr-icon { color: var(--color-muted); }
    .wr-row-actions { display: flex; flex-shrink: 0; align-items: center; gap: 10px; }
    .wr-status {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--color-secondary);
      font-size: var(--font-size-meta);
      white-space: nowrap;
    }
    .wr-status-dot { width: 7px; height: 7px; border-radius: 999px; background: var(--dot-completed); }
    .wr-status[data-tone="online"] .wr-status-dot { background: var(--dot-running); }
    .wr-status[data-tone="starting"] .wr-status-dot { background: var(--dot-approval); }
    .wr-status[data-tone="error"] .wr-status-dot { background: var(--dot-failed); }
    .wr-status[data-tone="loading"] .wr-status-dot { background: var(--dot-archived); animation: wr-pulse 1.4s ease-in-out infinite; }
    .wr-url {
      display: block;
      margin-top: 4px;
      color: var(--color-secondary);
      font-family: var(--code-font-family);
      font-size: var(--font-size-meta);
      line-height: 1.5;
      overflow-wrap: anywhere;
    }
    .wr-url-empty { color: var(--color-muted); }
    .wr-url-row .wr-btn { flex: 0 0 auto; margin-top: 2px; }

    .wr-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 28px;
      padding: 0 10px;
      border: 1px solid transparent;
      border-radius: var(--radius-control);
      font: inherit;
      font-size: var(--font-size-meta);
      font-weight: 500;
      line-height: 1.5;
      white-space: nowrap;
      cursor: pointer;
      transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease, color var(--dur-fast) ease, filter var(--dur-fast) ease;
    }
    .wr-btn:disabled { pointer-events: none; opacity: 0.45; }
    .wr-btn-primary { background: var(--color-accent); color: var(--color-base); }
    .wr-btn-primary:hover { filter: brightness(1.1); }
    .wr-btn-primary:active { filter: brightness(0.95); }
    .wr-btn-secondary {
      border-color: var(--color-line-strong);
      background: var(--color-elevated);
      color: var(--color-primary);
    }
    .wr-btn-secondary:hover { background: var(--color-hover); }
    .wr-btn-danger {
      border-color: color-mix(in srgb, var(--color-danger) 42%, transparent);
      background: transparent;
      color: var(--color-danger);
    }
    .wr-btn-danger:hover { background: color-mix(in srgb, var(--color-danger) 12%, transparent); }
    .wr-btn .wr-icon { flex: 0 0 auto; }
    .wr-feedback-btn { min-width: 86px; }
    .wr-feedback-btn .wr-icon-check { display: none; }
    .wr-feedback-btn[data-copied="true"] .wr-icon-copy { display: none; }
    .wr-feedback-btn[data-copied="true"] .wr-icon-check { display: inline-block; }

    .wr-device-list { margin: 0; padding: 0; list-style: none; }
    .wr-device { display: flex; align-items: center; gap: 12px; padding: 12px 16px; }
    .wr-device + .wr-device { border-top: 1px solid var(--color-line); }
    .wr-device-icon {
      display: grid;
      flex: 0 0 auto;
      width: 32px;
      height: 32px;
      place-items: center;
      border-radius: 999px;
      background: var(--color-hover);
      color: var(--color-secondary);
    }
    .wr-device-text { flex: 1; min-width: 0; }
    .wr-device-name { overflow: hidden; color: var(--color-primary); font-size: var(--font-size-body); font-weight: 500; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }
    .wr-device-meta { margin-top: 2px; color: var(--color-muted); font-size: var(--font-size-meta); line-height: 1.4; }
    .wr-device .wr-btn { flex: 0 0 auto; }
    .wr-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 28px 16px; color: var(--color-muted); font-size: var(--font-size-meta); }
    .wr-empty .wr-icon { width: 20px; height: 20px; }

    .wr-dialog {
      width: min(420px, calc(100vw - 32px));
      max-width: none;
      max-height: calc(100vh - 48px);
      margin: auto;
      padding: 0;
      overflow: auto;
      border: 1px solid var(--color-line-strong);
      border-radius: var(--radius-card);
      background: var(--color-surface);
      color: var(--color-primary);
      box-shadow: var(--shadow-dialog);
      font: inherit;
      outline: none;
    }
    .wr-dialog::backdrop { background: var(--color-overlay); }
    .wr-dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 20px 4px; }
    .wr-dialog-title { margin: 0; font-size: var(--font-size-body); font-weight: 600; line-height: 1.5; }
    .wr-dialog-close {
      display: grid;
      flex: 0 0 auto;
      width: 28px;
      height: 28px;
      padding: 0;
      place-items: center;
      border: 0;
      border-radius: var(--radius-chip);
      background: transparent;
      color: var(--color-muted);
      cursor: pointer;
    }
    .wr-dialog-close:hover { background: var(--color-hover); color: var(--color-primary); }
    .wr-dialog-body { padding: 10px 20px 20px; }
    .wr-qr-frame {
      position: relative;
      display: grid;
      width: 240px;
      height: 240px;
      margin: 0 auto;
      padding: 10px;
      box-sizing: border-box;
      place-items: center;
      border: 1px solid var(--color-line);
      border-radius: 12px;
      background: var(--color-elevated);
      overflow: hidden;
    }
    .wr-qr-frame[data-state="ready"],
    .wr-qr-frame[data-state="expired"] { background: #ffffff; border-color: #ffffff; }
    .wr-qr-frame[data-state="expired"] img { opacity: 0.14; }
    .wr-qr-frame img { display: block; width: 100%; height: 100%; object-fit: contain; }
    .wr-qr-placeholder { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 0 14px; color: var(--color-muted); font-size: var(--font-size-meta); line-height: 1.5; text-align: center; }
    .wr-qr-frame[data-state="ready"] .wr-qr-placeholder,
    .wr-qr-frame[data-state="expired"] .wr-qr-placeholder { display: none; }
    .wr-spinner {
      display: block;
      width: 22px;
      height: 22px;
      border: 2px solid var(--color-line-strong);
      border-top-color: var(--color-secondary);
      border-radius: 999px;
      animation: wr-spin 0.85s linear infinite;
    }
    .wr-qr-frame[data-state="error"] .wr-spinner { display: none; }
    .wr-qr-expired {
      position: absolute;
      inset: 0;
      display: none;
      place-items: center;
      background: rgba(255, 255, 255, 0.86);
      color: #111111;
      font-size: var(--font-size-meta);
      font-weight: 600;
    }
    .wr-qr-frame[data-state="expired"] .wr-qr-expired { display: grid; }
    .wr-manual-pair { margin: 14px 0 0; color: var(--color-secondary); }
    .wr-manual-pair summary { cursor: pointer; color: var(--color-muted); font-size: var(--font-size-meta); line-height: 1.5; }
    .wr-manual-pair summary:hover { color: var(--color-primary); }
    .wr-pair-details { display: grid; gap: 8px; margin: 10px 0 0; padding: 10px 12px; border: 1px solid var(--color-line); border-radius: var(--radius-control); background: var(--color-canvas); }
    .wr-pair-details > div { min-width: 0; }
    .wr-pair-details dt { color: var(--color-muted); font-size: var(--font-size-caption); line-height: 1.4; }
    .wr-pair-details dd { margin: 2px 0 0; min-width: 0; }
    .wr-pair-details code { display: block; color: var(--color-secondary); font-family: var(--code-font-family); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; user-select: all; }
    .wr-countdown { display: flex; align-items: center; justify-content: center; gap: 6px; margin-top: 10px; color: var(--color-muted); font-size: var(--font-size-caption); font-variant-numeric: tabular-nums; }
    .wr-countdown[data-expired="true"] { color: var(--color-danger); }
    .wr-dialog-alert {
      margin-top: 12px;
      padding: 8px 10px;
      border: 1px solid color-mix(in srgb, var(--color-danger) 38%, transparent);
      border-radius: var(--radius-control);
      background: color-mix(in srgb, var(--color-danger) 10%, transparent);
      color: var(--color-secondary);
      font-size: var(--font-size-meta);
      line-height: 1.45;
      overflow-wrap: anywhere;
    }
    .wr-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
    .wr-dialog-actions .wr-btn { min-height: 32px; padding: 0 14px; }
    .wr-pair-copy { min-width: 132px; }

    .wr-sr {
      position: absolute !important;
      width: 1px !important;
      height: 1px !important;
      margin: -1px !important;
      padding: 0 !important;
      overflow: hidden !important;
      clip-path: inset(50%) !important;
      white-space: nowrap !important;
      border: 0 !important;
    }
    @keyframes wr-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
    @keyframes wr-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .wr-btn, .wr-nav-button { transition: none; }
      .wr-spinner, .wr-nav-dot, .wr-status-dot { animation: none !important; }
    }
  `;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  let rootEl = null;
  let navEl = null;
  let navScroll = null;
  let contentCol = null;
  let navGroup = null;
  let navBtn = null;
  let page = null;
  let dialog = null;
  let io = null;
  let navObserver = null;
  let rootObserver = null;
  let syncScheduled = false;
  let settingsVisible = false;
  let remoteActive = false;
  let state = null;
  let lastError = "";
  let refreshPromise = null;
  let pollTimer = 0;
  let toggleBusy = false;
  let revokingId = "";
  let deviceFingerprint = "";
  let lastDevices = [];
  let pair = null;
  let pairState = "idle";
  let pairError = "";
  let pairRequestSeq = 0;
  let countdownTimer = 0;
  let copyResetTimer = 0;
  let pairCopyResetTimer = 0;
  let announcerTimer = 0;

  function byId(id) {
    return page ? page.querySelector("#" + id) : null;
  }

  function announce(message) {
    const node = byId("wr-announcer");
    if (!node) return;
    clearTimeout(announcerTimer);
    node.textContent = "";
    announcerTimer = setTimeout(() => {
      node.textContent = message;
    }, 30);
  }

  function errorMessage(error) {
    return String((error && error.message) || error || "请求失败");
  }

  async function admin(method, pathname, body) {
    if (!window.witness || typeof window.witness.remoteAdmin !== "function") {
      throw new Error("当前 Witness 版本没有远程连接接口，请重新安装远程桥接。");
    }
    const result = await window.witness.remoteAdmin(method, pathname, body || null);
    if (!result || result.ok !== true) throw new Error((result && result.error) || "请求失败");
    return result;
  }

  async function writeClipboard(text) {
    if (!text) return false;
    try {
      if (window.witness && typeof window.witness.clipboardWrite === "function") {
        const ok = await window.witness.clipboardWrite(text);
        if (ok === false) throw new Error("复制失败");
        return true;
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (error) {
      /* fall through to the legacy path */
    }
    try {
      const previous = document.activeElement;
      const field = document.createElement("textarea");
      field.value = text;
      field.setAttribute("readonly", "");
      field.style.cssText = "position:fixed;inset-block-start:0;opacity:0;pointer-events:none";
      document.body.appendChild(field);
      field.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } finally {
        field.remove();
        if (previous && typeof previous.focus === "function") previous.focus({ preventScroll: true });
      }
      return ok;
    } catch (error) {
      return false;
    }
  }

  function formatSeen(value) {
    if (!value) return "尚未连接";
    const time = new Date(value).getTime();
    if (!Number.isFinite(time)) return "尚未连接";
    const diff = Math.max(0, Date.now() - time);
    if (diff < 60 * 1000) return "刚刚活跃";
    if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + " 分钟前活跃";
    if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + " 小时前活跃";
    try {
      return new Date(time).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) + " 活跃";
    } catch (error) {
      return "已配对";
    }
  }

  function statusInfo() {
    if (!state) {
      if (lastError) return { label: "不可用", tone: "error" };
      return { label: "读取中…", tone: "loading" };
    }
    if (!state.enabled) return { label: "已暂停", tone: "paused" };
    if (!state.serverReady) return { label: "启动中", tone: "starting" };
    return { label: "已开启", tone: "online" };
  }

  function canPairNow() {
    return !!(state && state.enabled && state.serverReady && state.publicUrl);
  }

  function renderStatus() {
    const status = byId("wr-status");
    const statusText = byId("wr-status-text");
    const toggle = byId("wr-toggle");
    const url = byId("wr-url");
    const copy = byId("wr-copy-url");
    const pairOpen = byId("wr-pair-open");
    if (!status || !statusText || !toggle || !url || !copy || !pairOpen) return;

    const info = statusInfo();
    status.dataset.tone = info.tone;
    statusText.textContent = info.label;

    const enabled = !!(state && state.enabled);
    toggle.disabled = !state || toggleBusy;
    toggle.textContent = toggleBusy ? (enabled ? "正在暂停…" : "正在恢复…") : (state && !enabled ? "恢复" : "暂停");
    toggle.className = "wr-btn " + (state && !enabled ? "wr-btn-primary" : "wr-btn-secondary");

    const publicUrl = state && typeof state.publicUrl === "string" ? state.publicUrl : "";
    url.textContent = state ? (publicUrl || "尚未配置") : "—";
    url.classList.toggle("wr-url-empty", !!state && !publicUrl);
    copy.disabled = !publicUrl;

    pairOpen.disabled = !canPairNow() || pairState === "loading";

    const errorBox = byId("wr-error");
    const errorText = byId("wr-error-text");
    if (errorBox && errorText) {
      errorBox.hidden = !(lastError && remoteActive);
      errorText.textContent = lastError || "";
    }

    const dot = navBtn ? navBtn.querySelector(".wr-nav-dot") : null;
    if (dot) dot.dataset.tone = info.tone;
  }

  function renderDevices() {
    const list = byId("wr-devices");
    const empty = byId("wr-empty");
    const emptyText = byId("wr-empty-text");
    const count = byId("wr-device-count");
    if (!list || !empty || !emptyText || !count) return;

    const devices = state && Array.isArray(state.devices) ? state.devices : [];
    lastDevices = devices;
    count.textContent = state ? devices.length + " 台" : "—";
    if (!state) {
      list.hidden = true;
      empty.hidden = false;
      emptyText.textContent = lastError ? "无法读取已配对设备" : "读取中…";
      deviceFingerprint = "";
      list.replaceChildren();
      return;
    }
    const fingerprint = JSON.stringify(devices.map((device) => [device.id, device.name, device.lastSeenAt]));
    if (fingerprint === deviceFingerprint) return;
    deviceFingerprint = fingerprint;
    list.replaceChildren();

    if (!devices.length) {
      list.hidden = true;
      empty.hidden = false;
      emptyText.textContent = "还没有配对设备";
      return;
    }

    list.hidden = false;
    empty.hidden = true;
    for (const device of devices) {
      const item = document.createElement("li");
      item.className = "wr-device";

      const icon = document.createElement("span");
      icon.className = "wr-device-icon";
      icon.innerHTML = ICONS.smartphone;

      const text = document.createElement("div");
      text.className = "wr-device-text";
      const name = document.createElement("div");
      name.className = "wr-device-name";
      name.textContent = device.name || "未命名设备";
      const meta = document.createElement("div");
      meta.className = "wr-device-meta";
      meta.textContent = formatSeen(device.lastSeenAt);
      text.append(name, meta);

      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "wr-btn wr-btn-danger";
      revoke.dataset.action = "revoke";
      revoke.dataset.deviceId = String(device.id);
      revoke.setAttribute("aria-label", "撤销 " + (device.name || "未命名设备") + " 的访问权限");
      const busy = revokingId === String(device.id);
      revoke.disabled = busy;
      revoke.textContent = busy ? "撤销中…" : "撤销";

      item.append(icon, text, revoke);
      list.appendChild(item);
    }
  }

  function render() {
    if (!page) return;
    renderStatus();
    renderDevices();
    const pairOpen = byId("wr-pair-open");
    if (pairOpen) pairOpen.disabled = !canPairNow() || pairState === "loading";
    if (dialog && dialog.open && state && (!state.enabled || !state.publicUrl)) {
      closePairDialog();
    }
  }

  async function refresh(options) {
    const opts = options || {};
    if (refreshPromise) {
      if (!opts.force) return refreshPromise;
      try { await refreshPromise; } catch (error) { /* ignore */ }
    }
    const task = (async () => {
      try {
        const result = await admin("GET", "/admin/status");
        state = result;
        lastError = "";
      } catch (error) {
        lastError = errorMessage(error);
      }
      render();
      return state;
    })();
    refreshPromise = task;
    try {
      return await task;
    } finally {
      if (refreshPromise === task) refreshPromise = null;
    }
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      if (!remoteActive || !settingsVisible || document.hidden) return;
      refresh({ background: true }).catch(() => {});
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = 0;
    }
  }

  function syncSearch() {
    if (!navEl || !navScroll || !navGroup) return;
    const input = navEl.querySelector('input[aria-label="搜索设置"]');
    const query = input ? String(input.value || "").trim().toLowerCase() : "";
    const matches = !query || "远程连接".toLowerCase().includes(query);
    if (navGroup.hidden !== !matches) navGroup.hidden = !matches;
    const emptyMessage = navScroll.querySelector(":scope > p");
    if (emptyMessage && emptyMessage.hidden !== matches) emptyMessage.hidden = matches;
  }

  function syncNavOrder() {
    if (!navScroll || !navGroup) return;
    for (const child of navScroll.children) {
      if (child === navGroup || child.tagName !== "DIV") continue;
      const heading = child.querySelector(":scope > div");
      const label = heading ? String(heading.textContent || "").trim() : "";
      const group = label === "偏好" ? "preferences" : label === "模型" ? "model" : label === "归档" ? "archive" : "";
      if (group) {
        if (child.dataset.wrGroup !== group) child.dataset.wrGroup = group;
      } else if (child.hasAttribute("data-wr-group")) {
        child.removeAttribute("data-wr-group");
      }
    }
  }

  function setActiveNativeState() {
    if (!navEl) return;
    const nativeButtons = navEl.querySelectorAll(".mb-3:not(.wr-nav-group) button");
    for (const button of nativeButtons) {
      if (remoteActive && button.hasAttribute("aria-current")) button.removeAttribute("aria-current");
    }
    if (navBtn) {
      if (remoteActive && navBtn.getAttribute("aria-current") !== "true") navBtn.setAttribute("aria-current", "true");
      else if (!remoteActive && navBtn.hasAttribute("aria-current")) navBtn.removeAttribute("aria-current");
    }
  }

  function syncActiveState() {
    if (!rootEl || !navEl || !page) return;
    syncNavOrder();
    syncSearch();
    if (remoteActive) {
      if (rootEl.dataset.wrRemoteActive !== "true") rootEl.dataset.wrRemoteActive = "true";
      if (contentCol && contentCol.dataset.wrMode !== "remote") contentCol.dataset.wrMode = "remote";
      if (page.hidden) page.hidden = false;
      if (!navBtn.hasAttribute("aria-current")) navBtn.setAttribute("aria-current", "true");
      setActiveNativeState();
    }
  }

  function scheduleSync() {
    if (syncScheduled) return;
    syncScheduled = true;
    queueMicrotask(() => {
      syncScheduled = false;
      syncActiveState();
    });
  }

  function activateRemote() {
    if (!page || !rootEl || !contentCol) return;
    if (remoteActive) return;
    remoteActive = true;
    rootEl.dataset.wrRemoteActive = "true";
    contentCol.dataset.wrMode = "remote";
    page.hidden = false;
    syncNavOrder();
    setActiveNativeState();
    if (settingsVisible) {
      refresh({ background: true }).catch(() => {});
      startPolling();
    }
  }

  function deactivateRemote(clickedButton) {
    if (!remoteActive) return;
    remoteActive = false;
    stopPolling();
    if (rootEl) delete rootEl.dataset.wrRemoteActive;
    if (contentCol) contentCol.dataset.wrMode = "native";
    if (page) page.hidden = true;
    if (navBtn) navBtn.removeAttribute("aria-current");
    if (navEl) {
      const nativeButtons = navEl.querySelectorAll(".mb-3:not(.wr-nav-group) button");
      for (const button of nativeButtons) button.removeAttribute("aria-current");
    }
    if (clickedButton && clickedButton.isConnected) clickedButton.setAttribute("aria-current", "true");
    syncSearch();
    refresh({ background: true }).catch(() => {});
  }

  function updateCountdown() {
    if (!pair) return;
    const remaining = Math.max(0, Number(pair.expiresAt) - Date.now());
    const countdown = byId("wr-countdown");
    const countdownText = byId("wr-countdown-text");
    if (pairState === "ready" && remaining <= 0) {
      pairState = "expired";
      clearInterval(countdownTimer);
      countdownTimer = 0;
      applyPairState();
      return;
    }
    if (countdown && countdownText && (pairState === "ready" || pairState === "expired")) {
      const seconds = Math.ceil(remaining / 1000);
      const minutes = Math.floor(seconds / 60);
      const rest = seconds % 60;
      countdown.dataset.expired = pairState === "expired" ? "true" : "false";
      countdownText.textContent = pairState === "expired" ? "二维码已过期" : "有效期 " + String(minutes).padStart(2, "0") + ":" + String(rest).padStart(2, "0");
    }
  }

  function startCountdown() {
    clearInterval(countdownTimer);
    countdownTimer = setInterval(updateCountdown, 250);
    updateCountdown();
  }

  function setPairCodeDetails() {
    const details = byId("wr-manual-pair");
    const server = byId("wr-pair-server");
    const code = byId("wr-pair-code");
    if (!details || !server || !code) return;
    if (pair && (pairState === "ready" || pairState === "expired")) {
      server.textContent = pair.url || (state && state.publicUrl) || "";
      code.textContent = pair.code || "";
    } else {
      server.textContent = "";
      code.textContent = "";
    }
  }

  function applyPairState() {
    if (!dialog) return;
    const frame = byId("wr-qr-frame");
    const img = byId("wr-qr");
    const placeholder = byId("wr-qr-placeholder");
    const placeholderText = byId("wr-qr-message");
    const manual = byId("wr-manual-pair");
    const countdown = byId("wr-countdown");
    const alert = byId("wr-pair-error");
    const action = byId("wr-pair-copy");
    const actionText = byId("wr-pair-copy-text");
    if (!frame || !img || !placeholder || !placeholderText || !manual || !countdown || !alert || !action || !actionText) return;

    frame.dataset.state = pairState;
    dialog.setAttribute("aria-busy", pairState === "loading" ? "true" : "false");

    if (pair && pair.qrDataUrl && (pairState === "ready" || pairState === "expired") && /^data:image\//i.test(pair.qrDataUrl)) {
      if (img.getAttribute("src") !== pair.qrDataUrl) img.src = pair.qrDataUrl;
      img.hidden = false;
    } else {
      img.hidden = true;
      img.removeAttribute("src");
    }
    if (pairState === "loading") placeholderText.textContent = "正在生成二维码…";
    else if (pairState === "error") placeholderText.textContent = "无法生成二维码";
    else placeholderText.textContent = "";

    setPairCodeDetails();
    manual.hidden = !(pair && pairState === "ready");
    if (manual && manual.hidden) manual.open = false;

    countdown.hidden = !(pairState === "ready" || pairState === "loading");
    countdown.dataset.expired = pairState === "expired" ? "true" : "false";
    const countdownText = byId("wr-countdown-text");
    if (countdownText) {
      if (pairState === "loading") countdownText.textContent = "正在生成…";
      else if (pairState === "error") countdownText.textContent = "";
      else if (pairState === "expired") countdownText.textContent = "二维码已过期";
      else if (pair) {
        const seconds = Math.max(0, Math.ceil((Number(pair.expiresAt) - Date.now()) / 1000));
        countdownText.textContent = "有效期 " + String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
      }
    }

    alert.hidden = !(pairState === "error" && pairError);
    alert.textContent = pairState === "error" ? pairError : "";

    action.disabled = pairState === "loading";
    if (pairState === "ready") actionText.textContent = "复制配对链接";
    else if (pairState === "expired") actionText.textContent = "重新生成";
    else if (pairState === "error") actionText.textContent = "重试";
    else actionText.textContent = "生成中…";
  }

  async function createPair() {
    const seq = ++pairRequestSeq;
    clearInterval(countdownTimer);
    countdownTimer = 0;
    pair = null;
    pairState = "loading";
    pairError = "";
    const details = byId("wr-manual-pair");
    if (details) details.open = false;
    const errorBox = byId("wr-error");
    if (errorBox) errorBox.hidden = true;
    applyPairState();
    try {
      const result = await admin("POST", "/admin/pair/new", {});
      if (seq !== pairRequestSeq || !dialog || !dialog.open) return;
      const expiresAt = Number(result.expiresAt) || Date.now() + 5 * 60 * 1000;
      pair = {
        code: String(result.code || ""),
        payload: String(result.payload || ""),
        url: String(result.url || (state && state.publicUrl) || ""),
        expiresAt,
        qrDataUrl: String(result.qrDataUrl || ""),
      };
      pairState = "ready";
      pairError = "";
      applyPairState();
      startCountdown();
      if (!pair.qrDataUrl) {
        const manual = byId("wr-manual-pair");
        if (manual) manual.open = true;
      }
    } catch (error) {
      if (seq !== pairRequestSeq || !dialog || !dialog.open) return;
      pairState = "error";
      pairError = errorMessage(error);
      applyPairState();
    }
  }

  function openPairDialog() {
    if (!dialog || !canPairNow()) return;
    if (dialog.open) return;
    try {
      dialog.showModal();
    } catch (error) {
      return;
    }
    try { dialog.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
    pair = null;
    pairRequestSeq++;
    createPair();
  }

  function closePairDialog() {
    if (!dialog) return;
    pairRequestSeq++;
    clearInterval(countdownTimer);
    countdownTimer = 0;
    if (dialog.open) dialog.close();
    pair = null;
    pairState = "idle";
    pairError = "";
    const img = byId("wr-qr");
    if (img) {
      img.hidden = true;
      img.removeAttribute("src");
    }
    if (byId("wr-error")) byId("wr-error").hidden = true;
    render();
  }

  async function onCopyUrl() {
    if (!state || !state.publicUrl) return;
    const button = byId("wr-copy-url");
    const label = byId("wr-copy-url-text");
    if (!button || !label) return;
    const ok = await writeClipboard(state.publicUrl);
    if (!ok) {
      lastError = "复制失败，请手动选择地址复制。";
      render();
      return;
    }
    clearTimeout(copyResetTimer);
    button.dataset.copied = "true";
    label.textContent = "已复制";
    announce("公网地址已复制");
    copyResetTimer = setTimeout(() => {
      if (!button.isConnected) return;
      delete button.dataset.copied;
      label.textContent = "复制地址";
    }, COPY_FEEDBACK_MS);
  }

  async function onTogglePower() {
    if (!state || toggleBusy) return;
    toggleBusy = true;
    renderStatus();
    try {
      const nextEnabled = !state.enabled;
      await admin("POST", "/admin/power", { enabled: nextEnabled });
      announce(nextEnabled ? "远程访问已恢复" : "远程访问已暂停");
      await refresh({ background: true, force: true });
    } catch (error) {
      lastError = errorMessage(error);
      render();
    } finally {
      toggleBusy = false;
      renderStatus();
    }
  }

  async function onRevoke(deviceId) {
    if (!deviceId || revokingId) return;
    const device = lastDevices.find((item) => String(item.id) === String(deviceId));
    revokingId = String(deviceId);
    deviceFingerprint = "";
    renderDevices();
    try {
      await admin("POST", "/admin/devices/revoke", { id: deviceId });
      announce("已撤销 " + ((device && device.name) || "设备") + " 的访问权限");
      await refresh({ background: true, force: true });
    } catch (error) {
      lastError = errorMessage(error);
      render();
    } finally {
      revokingId = "";
      deviceFingerprint = "";
      renderDevices();
    }
  }

  async function onCopyPairLink() {
    const action = byId("wr-pair-copy");
    const actionText = byId("wr-pair-copy-text");
    if (!action || !actionText) return;
    if (pairState === "error" || pairState === "expired") {
      createPair();
      return;
    }
    if (!pair || !pair.payload) return;
    const ok = await writeClipboard(pair.payload);
    if (!ok) {
      clearTimeout(pairCopyResetTimer);
      actionText.textContent = "复制失败";
      announce("复制失败，请重试");
      pairCopyResetTimer = setTimeout(() => {
        if (!dialog || !dialog.open || pairState !== "ready" || !actionText.isConnected) return;
        actionText.textContent = "复制配对链接";
      }, COPY_FEEDBACK_MS);
      return;
    }
    clearTimeout(pairCopyResetTimer);
    actionText.textContent = "已复制";
    announce("配对链接已复制");
    pairCopyResetTimer = setTimeout(() => {
      if (!dialog || !dialog.open || pairState !== "ready" || !actionText.isConnected) return;
      actionText.textContent = "复制配对链接";
    }, COPY_FEEDBACK_MS);
  }

  function buildMarkup() {
    return [
      '<div class="wr-header drag"><h2 class="wr-title" id="wr-page-title">远程连接</h2></div>',
      '<div class="wr-scroll">',
      '<div class="wr-main">',
      '<div class="wr-alert" id="wr-error" role="alert" hidden>',
      ICONS.alert,
      '<span class="wr-alert-text" id="wr-error-text"></span>',
      '<button type="button" class="wr-btn wr-btn-secondary" id="wr-retry">重试</button>',
      "</div>",
      '<section class="wr-section" aria-labelledby="wr-access-title">',
      '<h3 class="wr-section-title" id="wr-access-title">远程访问</h3>',
      '<div class="wr-card">',
      '<div class="wr-row">',
      '<span class="wr-row-text"><span class="wr-row-label">' + ICONS.smartphone + "手机访问</span></span>",
      '<div class="wr-row-actions">',
      '<span class="wr-status" id="wr-status" data-tone="loading"><span class="wr-status-dot" aria-hidden="true"></span><span id="wr-status-text">读取中…</span></span>',
      '<button type="button" class="wr-btn wr-btn-secondary" id="wr-toggle" disabled>暂停</button>',
      "</div></div>",
      '<div class="wr-row">',
      '<span class="wr-row-text"><span class="wr-row-label">' + ICONS.globe + "公网地址</span>",
      '<code class="wr-url" id="wr-url">—</code></span>',
      '<button type="button" class="wr-btn wr-btn-secondary wr-feedback-btn" id="wr-copy-url" disabled>' + ICONS.copy + '<span id="wr-copy-url-text">复制地址</span>' + ICONS.check + "</button>",
      "</div>",
      '<div class="wr-row">',
      '<span class="wr-row-text"><span class="wr-row-label">' + ICONS.qr + "配对手机</span></span>",
      '<button type="button" class="wr-btn wr-btn-primary" id="wr-pair-open" disabled>' + ICONS.qr + "生成配对二维码</button>",
      "</div>",
      "</div></section>",
      '<section class="wr-section" aria-labelledby="wr-devices-title">',
      '<div class="wr-section-head"><h3 class="wr-section-title" id="wr-devices-title">已配对设备</h3><span class="wr-section-meta" id="wr-device-count">—</span></div>',
      '<div class="wr-card">',
      '<ul class="wr-device-list" id="wr-devices" aria-label="已配对设备" hidden></ul>',
      '<div class="wr-empty" id="wr-empty">' + ICONS.smartphone + '<span id="wr-empty-text">读取中…</span></div>',
      "</div></section>",
      "</div></div>",
      '<dialog class="wr-dialog" id="wr-pair-dialog" aria-labelledby="wr-dialog-title">',
      '<div class="wr-dialog-head"><h2 class="wr-dialog-title" id="wr-dialog-title">配对手机</h2>',
      '<button type="button" class="wr-dialog-close" id="wr-pair-close" aria-label="关闭">' + ICONS.x + "</button></div>",
      '<div class="wr-dialog-body">',
      '<div class="wr-qr-frame" id="wr-qr-frame" data-state="loading">',
      '<img id="wr-qr" alt="配对二维码" hidden />',
      '<div class="wr-qr-placeholder" id="wr-qr-placeholder"><span class="wr-spinner" aria-hidden="true"></span><span id="wr-qr-message">正在生成二维码…</span></div>',
      '<div class="wr-qr-expired" id="wr-qr-expired">二维码已过期</div>',
      "</div>",
      '<div class="wr-countdown" id="wr-countdown" hidden><span id="wr-countdown-text"></span></div>',
      '<div class="wr-dialog-alert" id="wr-pair-error" role="alert" hidden></div>',
      '<details class="wr-manual-pair" id="wr-manual-pair" hidden><summary>手动配对</summary>',
      '<dl class="wr-pair-details"><div><dt>服务器</dt><dd><code id="wr-pair-server"></code></dd></div><div><dt>配对码</dt><dd><code id="wr-pair-code"></code></dd></div></dl></details>',
      '<div class="wr-dialog-actions"><button type="button" class="wr-btn wr-btn-primary wr-pair-copy" id="wr-pair-copy" disabled><span id="wr-pair-copy-text">生成中…</span></button></div>',
      "</div></dialog>",
      '<div class="wr-sr" id="wr-announcer" role="status" aria-live="polite" aria-atomic="true"></div>',
    ].join("");
  }

  function buildNavGroup() {
    const group = document.createElement("div");
    group.className = "mb-3 wr-nav-group";
    group.setAttribute(NAV_ATTR, "true");
    group.innerHTML = [
      '<div class="wr-nav-label">远程</div>',
      '<button type="button" class="wr-nav-button" data-wr-nav-item aria-controls="' + PAGE_ID + '">',
      ICONS.radio,
      '<span class="wr-nav-text">远程连接</span>',
      '<span class="wr-nav-dot" data-tone="loading" aria-hidden="true"></span>',
      "</button>",
    ].join("");
    return group;
  }

  function isSettingsVisible() {
    return !!(rootEl && rootEl.isConnected && rootEl.getClientRects().length > 0);
  }

  function onVisibilityChanged(visible) {
    const wasVisible = settingsVisible;
    settingsVisible = visible;
    if (!visible) {
      stopPolling();
      if (dialog && dialog.open) closePairDialog();
      return;
    }
    if (!wasVisible) {
      if (remoteActive) {
        refresh({ background: true }).catch(() => {});
        startPolling();
      } else {
        refresh({ background: true }).catch(() => {});
      }
    }
  }

  function bindEvents() {
    navGroup.querySelector("[data-wr-nav-item]").addEventListener("click", (event) => {
      event.preventDefault();
      activateRemote();
    });

    navScroll.addEventListener("click", (event) => {
      const target = event.target && event.target.closest ? event.target.closest("button") : null;
      if (!target || navGroup.contains(target)) return;
      if (!navScroll.contains(target)) return;
      const group = target.closest(".mb-3:not(.wr-nav-group)");
      if (!group) return;
      deactivateRemote(target);
    });

    navEl.addEventListener("input", (event) => {
      if (event.target && event.target.matches && event.target.matches('input[aria-label="搜索设置"]')) {
        syncSearch();
        scheduleSync();
      }
    });

    byId("wr-toggle").addEventListener("click", onTogglePower);
    byId("wr-copy-url").addEventListener("click", onCopyUrl);
    byId("wr-pair-open").addEventListener("click", openPairDialog);
    byId("wr-retry").addEventListener("click", () => {
      refresh({ background: true }).catch(() => {});
    });

    byId("wr-devices").addEventListener("click", (event) => {
      const button = event.target && event.target.closest ? event.target.closest('button[data-action="revoke"]') : null;
      if (!button) return;
      onRevoke(button.dataset.deviceId);
    });

    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        closePairDialog();
      }
    });
    byId("wr-pair-close").addEventListener("click", closePairDialog);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closePairDialog();
    });
    dialog.addEventListener("close", () => {
      pairRequestSeq++;
      clearInterval(countdownTimer);
      countdownTimer = 0;
      pair = null;
      pairState = "idle";
      pairError = "";
      const img = byId("wr-qr");
      if (img) {
        img.hidden = true;
        img.removeAttribute("src");
      }
      const manual = byId("wr-manual-pair");
      if (manual) manual.open = false;
      if (page) render();
    });
    byId("wr-pair-copy").addEventListener("click", onCopyPairLink);
  }

  function mount(root, nav) {
    cleanupMount();
    rootEl = root;
    navEl = nav;
    navScroll = Array.from(nav.children).find((child) => child.classList && child.classList.contains("overflow-y-auto")) || nav.lastElementChild;
    contentCol = nav.nextElementSibling;
    if (!navScroll || !contentCol) return;

    rootEl.setAttribute("data-wr-settings-root", "true");
    contentCol.setAttribute("data-wr-content-col", "true");
    navScroll.setAttribute("data-wr-nav-scroll", "true");

    navGroup = buildNavGroup();
    navScroll.appendChild(navGroup);
    navBtn = navGroup.querySelector("[data-wr-nav-item]");

    page = document.createElement("div");
    page.id = PAGE_ID;
    page.className = "wr-page";
    page.hidden = true;
    page.innerHTML = buildMarkup();
    contentCol.appendChild(page);
    dialog = byId("wr-pair-dialog");

    bindEvents();
    syncNavOrder();
    syncSearch();
    render();

    navObserver = new MutationObserver(() => scheduleSync());
    navObserver.observe(navEl, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "aria-current"] });

    try {
      io = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (entry) onVisibilityChanged(entry.isIntersecting);
      }, { threshold: 0 });
      io.observe(rootEl);
    } catch (error) {
      io = null;
    }
    if (isSettingsVisible()) onVisibilityChanged(true);
    if (remoteActive) syncActiveState();
  }

  function cleanupMount() {
    stopPolling();
    clearInterval(countdownTimer);
    countdownTimer = 0;
    clearTimeout(copyResetTimer);
    clearTimeout(pairCopyResetTimer);
    syncScheduled = false;
    if (io) {
      try { io.disconnect(); } catch (error) { /* ignore */ }
      io = null;
    }
    if (navObserver) {
      try { navObserver.disconnect(); } catch (error) { /* ignore */ }
      navObserver = null;
    }
    if (rootObserver) {
      try { rootObserver.disconnect(); } catch (error) { /* ignore */ }
      rootObserver = null;
    }
    rootEl = null;
    navEl = null;
    navScroll = null;
    contentCol = null;
    navGroup = null;
    navBtn = null;
    page = null;
    dialog = null;
    settingsVisible = false;
    deviceFingerprint = "";
    lastDevices = [];
    pair = null;
    pairState = "idle";
    pairError = "";
  }

  function findAndMount() {
    const nav = document.querySelector('nav[aria-label="设置分类"]');
    if (!nav) return false;
    const root = nav.parentElement;
    const content = nav.nextElementSibling;
    if (!root || !content) return false;
    if (rootEl === root && navEl === nav && navGroup && navGroup.isConnected && page && page.isConnected) {
      if (navGroup.parentElement !== navScroll) navScroll.appendChild(navGroup);
      if (page.parentElement !== contentCol) contentCol.appendChild(page);
      return true;
    }
    mount(root, nav);
    return true;
  }

  function boot() {
    ensureStyles();
    if (findAndMount()) return;
    const host = document.getElementById("root") || document.body;
    if (!host) return;
    rootObserver = new MutationObserver(() => {
      if (findAndMount()) {
        if (rootObserver) {
          rootObserver.disconnect();
          rootObserver = null;
        }
      }
    });
    rootObserver.observe(host, { childList: true, subtree: true });
    if (findAndMount() && rootObserver) {
      rootObserver.disconnect();
      rootObserver = null;
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
