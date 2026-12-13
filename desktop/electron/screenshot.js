/* Region screenshot overlay (QQ/WeChat style), vanilla JS for speed:
 * drag to select (live size + loupe with pixel color), annotate
 * (rect/pen/arrow/mosaic), then copy / save / pin. The heavy lifting
 * (screen capture, clipboard, save dialog, pin window) lives in the
 * main process; this page only draws and collects the selection. */
(function () {
  const bridge = window.witness;
  const app = document.getElementById("app");
  const img = document.getElementById("shot");
  const maskC = document.getElementById("mask");
  const drawC = document.getElementById("draw");
  const mctx = maskC.getContext("2d");
  const dctx = drawC.getContext("2d");
  const sizeLabel = document.getElementById("sizeLabel");
  const loupe = document.getElementById("loupe");
  const loupeCanvas = document.getElementById("loupeCanvas");
  const loupeCtx = loupeCanvas.getContext("2d");
  const loupePos = document.getElementById("loupePos");
  const loupeColor = document.getElementById("loupeColor");
  const hint = document.getElementById("hint");
  const toolbar = document.getElementById("toolbar");
  const colorsRow = document.getElementById("colors");
  const sampleC = document.createElement("canvas");
  sampleC.width = 1;
  sampleC.height = 1;
  const sampleCtx = sampleC.getContext("2d", { willReadFrequently: true });

  const ICONS = {
    rect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="6" width="16" height="12" rx="1.5"/></svg>',
    pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19 19 5"/><path d="M9 5h10v10"/></svg>',
    mosaic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/></svg>',
    undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    save: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 21h16"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M9 4h6l-1 6 3 4H7l3-4Z"/><path d="M12 14v8"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5 10 18 20 6"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 5l14 14M19 5 5 19"/></svg>',
  };

  const TOOLS = [
    ["rect", "矩形标注"],
    ["pen", "画笔"],
    ["arrow", "箭头"],
    ["mosaic", "马赛克"],
  ];
  const PALETTE = ["#ff3b30", "#ff9500", "#ffd60a", "#34c759", "#0a84ff", "#bf5af2", "#ffffff", "#1c1c1e"];

  let sel = null; // {x,y,w,h} CSS px
  let drag = null; // {mode:'new'|'move'|'resize', handle?, startX,startY, orig, offX,offY}
  let tool = null;
  let color = PALETTE[0];
  let strokeStart = null; // {x,y,points:[], snapshot}
  let undoStack = [];
  let imgReady = false;

  const handles = [];
  const HANDLE_DIRS = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  for (const dir of HANDLE_DIRS) {
    const el = document.createElement("div");
    el.className = "handle";
    el.dataset.dir = dir;
    app.appendChild(el);
    handles.push(el);
  }
  const handlePos = (dir) => {
    const { x, y, w, h } = sel;
    const midX = x + w / 2;
    const midY = y + h / 2;
    return {
      nw: [x, y], n: [midX, y], ne: [x + w, y], e: [x + w, midY],
      se: [x + w, y + h], s: [midX, y + h], sw: [x, y + h], w: [x, midY],
    }[dir];
  };

  // ---- toolbar (built once) ----
  let toolBtns = {};
  function buildToolbar() {
    toolbar.innerHTML = "";
    toolBtns = {};
    const mk = (action, title, svg, cls) => {
      const b = document.createElement("button");
      b.type = "button";
      b.title = title;
      b.setAttribute("aria-label", title);
      if (cls) b.className = cls;
      b.innerHTML = svg;
      b.addEventListener("mousedown", (e) => e.stopPropagation());
      b.addEventListener("click", (e) => { e.stopPropagation(); action(); });
      toolbar.appendChild(b);
      return b;
    };
    for (const [id, title] of TOOLS) {
      toolBtns[id] = mk(() => setTool(tool === id ? null : id), title, ICONS[id]);
    }
    const sep = document.createElement("span");
    sep.className = "sep";
    toolbar.appendChild(sep);
    mk(() => undoStroke(), "撤销一步 (Ctrl+Z)", ICONS.undo);
    mk(() => void confirmAction("copy"), "复制到剪贴板 (回车)", ICONS.copy);
    mk(() => void confirmAction("save"), "保存为文件 (Ctrl+S)", ICONS.save);
    mk(() => void confirmAction("pin"), "钉在屏幕上", ICONS.pin);
    const sep2 = document.createElement("span");
    sep2.className = "sep";
    toolbar.appendChild(sep2);
    mk(() => void confirmAction("copy"), "完成并复制", ICONS.check, "ok");
    mk(() => close("cancel"), "取消 (Esc)", ICONS.x);
  }
  function buildColors() {
    colorsRow.innerHTML = "";
    for (const c of PALETTE) {
      const b = document.createElement("button");
      b.type = "button";
      b.style.background = c;
      b.title = c;
      b.className = color === c ? "active" : "";
      b.addEventListener("mousedown", (e) => e.stopPropagation());
      b.addEventListener("click", (e) => { e.stopPropagation(); color = c; buildColors(); });
      colorsRow.appendChild(b);
    }
  }
  function setTool(t) {
    tool = t;
    for (const [id, btn] of Object.entries(toolBtns)) {
      btn.classList.toggle("active", tool === id);
    }
    colorsRow.style.display = tool ? "flex" : "none";
    app.style.cursor = tool ? "crosshair" : "crosshair";
    if (tool) buildColors();
    render();
  }
  buildToolbar();
  buildColors();

  function undoStroke() {
    const snap = undoStack.pop();
    if (!snap) return;
    dctx.putImageData(snap, 0, 0);
  }
  function pushUndo() {
    try {
      undoStack.push(dctx.getImageData(0, 0, drawC.width, drawC.height));
      if (undoStack.length > 20) undoStack.shift();
    } catch { /* tainted canvas: skip undo support */ }
  }

  function setupCanvases() {
    const dpr = window.devicePixelRatio || 1;
    for (const c of [maskC, drawC]) {
      c.width = Math.round(window.innerWidth * dpr);
      c.height = Math.round(window.innerHeight * dpr);
    }
    dctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    dctx.lineCap = "round";
    dctx.lineJoin = "round";
  }

  function render() {
    const dpr = window.devicePixelRatio || 1;
    mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    // No dimming before a selection exists: the screen stays at full
    // brightness while the user is aiming (QQ/WeChat do the same).
    // Dimming the whole screen up front read as "截图太暗".
    mctx.fillStyle = "rgba(0,0,0,0.4)";
    if (!sel) {
      // transparent — nothing painted
    } else {
      const { x, y, w, h } = sel;
      mctx.fillRect(0, 0, window.innerWidth, y);
      mctx.fillRect(0, y + h, window.innerWidth, window.innerHeight - y - h);
      mctx.fillRect(0, y, x, h);
      mctx.fillRect(x + w, y, window.innerWidth - x - w, h);
      // Live selection frame, drawn on every drag mousemove: a 2px
      // white edge with an accent inner line so the box reads clearly
      // on both bright and dark content while dragging.
      mctx.strokeStyle = "rgba(255,255,255,0.95)";
      mctx.lineWidth = 2;
      mctx.strokeRect(x + 1, y + 1, Math.max(0, w - 2), Math.max(0, h - 2));
      mctx.strokeStyle = "rgba(43,127,255,0.55)";
      mctx.lineWidth = 1;
      mctx.strokeRect(x + 3.5, y + 3.5, Math.max(0, w - 7), Math.max(0, h - 7));
    }
    // handles + size label
    const showSel = !!sel && sel.w > 4 && sel.h > 4;
    for (const el of handles) {
      if (!showSel) { el.style.display = "none"; continue; }
      const [hx, hy] = handlePos(el.dataset.dir);
      el.style.display = "block";
      el.style.left = hx + "px";
      el.style.top = hy + "px";
    }
    if (showSel) {
      sizeLabel.style.display = "block";
      sizeLabel.textContent = `${Math.round(sel.w)} × ${Math.round(sel.h)}`;
      const above = sel.y > 34;
      sizeLabel.style.left = sel.x + "px";
      sizeLabel.style.top = (above ? sel.y - 26 : sel.y + sel.h + 8) + "px";
    } else {
      sizeLabel.style.display = "none";
    }
    positionToolbar();
  }

  function positionToolbar() {
    const show = !!sel && sel.w > 4 && sel.h > 4;
    toolbar.style.display = show ? "flex" : "none";
    if (!show) { colorsRow.style.display = tool && show ? "flex" : "none"; return; }
    const tw = toolbar.offsetWidth || 340;
    const th = toolbar.offsetHeight || 44;
    let left = sel.x + sel.w / 2 - tw / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
    // QQ/WeChat style: the toolbar attaches flush to the selection's
    // bottom edge (below it, or inside it when there is no room
    // below). The clamp keeps it on-screen for edge-touching
    // selections, where a negative offset previously hid it entirely.
    const below = sel.y + sel.h + th <= window.innerHeight - 8;
    let top = below ? sel.y + sel.h : sel.y + sel.h - th;
    top = Math.max(8, Math.min(top, Math.max(8, window.innerHeight - th - 8)));
    toolbar.style.left = left + "px";
    toolbar.style.top = top + "px";
    if (tool) {
      colorsRow.style.display = "flex";
      const cw = colorsRow.offsetWidth || 180;
      const ch = colorsRow.offsetHeight || 34;
      colorsRow.style.left = Math.max(8, Math.min(left + tw - cw, window.innerWidth - cw - 8)) + "px";
      colorsRow.style.top = (below ? top + th + 6 : top - ch - 6) + "px";
    } else {
      colorsRow.style.display = "none";
    }
  }

  function drawLoupe(cx, cy) {
    if (!imgReady || !img.naturalWidth) return;
    const ZOOM = 8;
    const S = 168;
    const rect = loupeCanvas.getBoundingClientRect();
    let lx = cx + 18;
    let ly = cy + 18;
    if (lx + S + 8 > window.innerWidth) lx = cx - S - 18;
    if (ly + S + 8 > window.innerHeight) ly = cy - S - 18;
    loupe.style.display = "block";
    loupe.style.left = lx + "px";
    loupe.style.top = ly + "px";
    // source window (CSS px) -> source image px
    const srcSizeCss = S / ZOOM;
    const sxCss = Math.max(0, Math.min(window.innerWidth - srcSizeCss, cx - srcSizeCss / 2));
    const syCss = Math.max(0, Math.min(window.innerHeight - srcSizeCss, cy - srcSizeCss / 2));
    const sx = (sxCss / window.innerWidth) * img.naturalWidth;
    const sy = (syCss / window.innerHeight) * img.naturalHeight;
    const sw = (srcSizeCss / window.innerWidth) * img.naturalWidth;
    const sh = (srcSizeCss / window.innerHeight) * img.naturalHeight;
    loupeCtx.imageSmoothingEnabled = false;
    loupeCtx.clearRect(0, 0, S, S);
    loupeCtx.drawImage(img, sx, sy, sw, sh, 0, 0, S, S);
    // pixel grid + center crosshair
    loupeCtx.strokeStyle = "rgba(255,255,255,0.25)";
    loupeCtx.lineWidth = 1;
    const gridStep = S / srcSizeCss;
    loupeCtx.beginPath();
    for (let gx = gridStep; gx < S; gx += gridStep) {
      loupeCtx.moveTo(gx, 0); loupeCtx.lineTo(gx, S);
    }
    for (let gy = gridStep; gy < S; gy += gridStep) {
      loupeCtx.moveTo(0, gy); loupeCtx.lineTo(S, gy);
    }
    loupeCtx.stroke();
    loupeCtx.beginPath();
    loupeCtx.moveTo(S / 2, 0); loupeCtx.lineTo(S / 2, S);
    loupeCtx.moveTo(0, S / 2); loupeCtx.lineTo(S, S / 2);
    loupeCtx.stroke();
    loupeCtx.strokeStyle = "#ff3b30";
    loupeCtx.strokeRect(S / 2 - ZOOM / 2 + 0.5, S / 2 - ZOOM / 2 + 0.5, ZOOM, ZOOM);
    // sample pixel color at cursor
    const px = Math.max(0, Math.min(img.naturalWidth - 1, Math.round((cx / window.innerWidth) * img.naturalWidth)));
    const py = Math.max(0, Math.min(img.naturalHeight - 1, Math.round((cy / window.innerHeight) * img.naturalHeight)));
    sampleCtx.clearRect(0, 0, 1, 1);
    sampleCtx.drawImage(img, px, py, 1, 1, 0, 0, 1, 1);
    let hex = "#000000", rgb = "";
    try {
      const d = sampleCtx.getImageData(0, 0, 1, 1).data;
      hex = "#" + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("");
      rgb = `RGB(${d[0]}, ${d[1]}, ${d[2]})`;
    } catch { /* ignore */ }
    loupePos.textContent = `${px}, ${py}`;
    loupeColor.innerHTML = "";
    const swatch = document.createElement("span");
    swatch.className = "sw";
    swatch.style.background = hex;
    loupeColor.appendChild(swatch);
    loupeColor.appendChild(document.createTextNode(`${hex} ${rgb}`));
    void rect;
  }
  function hideLoupe() { loupe.style.display = "none"; }

  function hitHandle(x, y) {
    if (!sel) return null;
    for (const dir of HANDLE_DIRS) {
      const [hx, hy] = handlePos(dir);
      if (Math.abs(x - hx) <= 7 && Math.abs(y - hy) <= 7) return dir;
    }
    return null;
  }

  function strokeStyle() {
    dctx.strokeStyle = color;
    dctx.fillStyle = color;
    dctx.lineWidth = 3.5;
  }

  function drawCurrentStroke(curX, curY) {
    if (!strokeStart || !tool) return;
    const s = strokeStart;
    strokeStyle();
    if (tool === "pen") {
      dctx.beginPath();
      dctx.moveTo(s.x, s.y);
      for (const p of s.points) dctx.lineTo(p[0], p[1]);
      dctx.lineTo(curX, curY);
      dctx.stroke();
    } else if (tool === "rect") {
      dctx.strokeRect(s.x, s.y, curX - s.x, curY - s.y);
    } else if (tool === "arrow") {
      const ang = Math.atan2(curY - s.y, curX - s.x);
      const head = 12;
      dctx.beginPath();
      dctx.moveTo(s.x, s.y);
      dctx.lineTo(curX, curY);
      dctx.moveTo(curX, curY);
      dctx.lineTo(curX - head * Math.cos(ang - 0.45), curY - head * Math.sin(ang - 0.45));
      dctx.moveTo(curX, curY);
      dctx.lineTo(curX - head * Math.cos(ang + 0.45), curY - head * Math.sin(ang + 0.45));
      dctx.stroke();
    } else if (tool === "mosaic") {
      dctx.save();
      dctx.globalAlpha = 0.45;
      dctx.fillStyle = color;
      dctx.fillRect(s.x, s.y, curX - s.x, curY - s.y);
      dctx.restore();
    }
  }

  function bakeMosaic(x0, y0, x1, y1) {
    const rx = Math.min(x0, x1), ry = Math.min(y0, y1);
    const rw = Math.abs(x1 - x0), rh = Math.abs(y1 - y0);
    if (rw < 4 || rh < 4) return;
    const BLOCK = 14;
    const cols = Math.max(1, Math.round(rw / BLOCK));
    const rows = Math.max(1, Math.round(rh / BLOCK));
    const tmp = document.createElement("canvas");
    tmp.width = cols; tmp.height = rows;
    const tctx = tmp.getContext("2d");
    const sx = (rx / window.innerWidth) * img.naturalWidth;
    const sy = (ry / window.innerHeight) * img.naturalHeight;
    const sw = (rw / window.innerWidth) * img.naturalWidth;
    const sh = (rh / window.innerHeight) * img.naturalHeight;
    tctx.drawImage(img, sx, sy, sw, sh, 0, 0, cols, rows);
    // include already-drawn annotations under the mosaic area
    const dpr = window.devicePixelRatio || 1;
    tctx.globalCompositeOperation = "source-over";
    tctx.drawImage(drawC, rx * dpr, ry * dpr, rw * dpr, rh * dpr, 0, 0, cols, rows);
    dctx.save();
    dctx.imageSmoothingEnabled = false;
    dctx.drawImage(tmp, 0, 0, cols, rows, rx, ry, rw, rh);
    dctx.restore();
  }

  function exportPng() {
    const dpr = window.devicePixelRatio || 1;
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(sel.w * dpr));
    out.height = Math.max(1, Math.round(sel.h * dpr));
    const c = out.getContext("2d");
    const sx = (sel.x / window.innerWidth) * img.naturalWidth;
    const sy = (sel.y / window.innerHeight) * img.naturalHeight;
    const sw = (sel.w / window.innerWidth) * img.naturalWidth;
    const sh = (sel.h / window.innerHeight) * img.naturalHeight;
    c.drawImage(img, sx, sy, sw, sh, 0, 0, out.width, out.height);
    c.drawImage(drawC, sel.x * dpr, sel.y * dpr, sel.w * dpr, sel.h * dpr, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  }

  let confirming = false;
  async function confirmAction(kind) {
    if (!sel || sel.w <= 4 || sel.h <= 4 || confirming) return;
    confirming = true;
    let png;
    try {
      png = exportPng();
    } catch {
      confirming = false;
      return;
    }
    // Dismiss the overlay FIRST for copy/pin: exporting + IPC-decoding
    // a multi-MB PNG took long enough that the click felt stuck (and
    // repeated clicks re-exported). The hidden page keeps running, so
    // the clipboard/pin IPC below still completes. Save is exempt:
    // main hides the overlay itself around the dialog and re-shows it
    // on cancel.
    // Capture dimensions BEFORE close(): close() resets sel to null.
    const selW = Math.round(sel.w);
    const selH = Math.round(sel.h);
    if (kind !== "save") close("done");
    try {
      if (kind === "copy") await bridge?.screenshotCopy?.(png);
      else if (kind === "save") {
        const ok = await bridge?.screenshotSave?.(png);
        if (!ok) {
          confirming = false;
          return; // user cancelled the dialog: main re-showed the overlay
        }
      } else if (kind === "pin") {
        await bridge?.screenshotPin?.(png, selW, selH);
      }
    } catch {
      confirming = false;
      return;
    }
    confirming = false;
    if (kind === "save") close("done");
  }

  function close(_reason) {
    // Clear the selection the moment the screenshot finishes/cancels:
    // the box must vanish with this capture, never linger into the
    // next one (the next show's reset alone left a visible stale
    // frame box when the window was revealed before the IPC landed).
    reset();
    bridge?.screenshotClose?.();
  }

  function reset() {
    sel = null;
    drag = null;
    strokeStart = null;
    confirming = false;
    undoStack = [];
    setTool(null);
    dctx.setTransform(1, 0, 0, 1, 0, 0);
    dctx.clearRect(0, 0, drawC.width, drawC.height);
    dctx.setTransform(window.devicePixelRatio || 1, 0, 0, window.devicePixelRatio || 1, 0, 0);
    dctx.lineCap = "round";
    dctx.lineJoin = "round";
    hideLoupe();
    render();
  }

  app.addEventListener("mousedown", (e) => {
    if (!imgReady) return;
    hint.style.display = "none";
    const x = e.clientX, y = e.clientY;
    // annotate inside an existing selection
    if (tool && sel && x >= sel.x && x <= sel.x + sel.w && y >= sel.y && y <= sel.y + sel.h) {
      pushUndo();
      strokeStart = { x, y, points: [[x, y]] };
      return;
    }
    const handle = hitHandle(x, y);
    if (handle && sel) {
      drag = { mode: "resize", handle, startX: x, startY: y, orig: { ...sel } };
      return;
    }
    if (sel && x >= sel.x && x <= sel.x + sel.w && y >= sel.y && y <= sel.y + sel.h) {
      drag = { mode: "move", offX: x - sel.x, offY: y - sel.y };
      return;
    }
    // QQ-style lock: once a selection is confirmed (mouse released),
    // its size stays fixed. Pressing outside only *arms* a redraw —
    // the old selection survives a plain click and is replaced only
    // once the drag actually moves.
    if (sel && sel.w > 4 && sel.h > 4) {
      drag = { mode: "new-pending", startX: x, startY: y };
      return;
    }
    drag = { mode: "new", startX: x, startY: y };
    sel = { x, y, w: 0, h: 0 };
    setTool(null);
    render();
  });

  window.addEventListener("mousemove", (e) => {
    const x = e.clientX, y = e.clientY;
    if (strokeStart && tool) {
      const snap = undoStack[undoStack.length - 1];
      if (snap) dctx.putImageData(snap, 0, 0);
      strokeStart.points.push([x, y]);
      drawCurrentStroke(x, y);
      return;
    }
    if (drag) {
      hideLoupe();
      if (drag.mode === "new-pending") {
        if (Math.abs(x - drag.startX) + Math.abs(y - drag.startY) <= 6) return;
        drag = { mode: "new", startX: drag.startX, startY: drag.startY };
        sel = { x: drag.startX, y: drag.startY, w: 0, h: 0 };
        setTool(null);
      }
      if (drag.mode === "new") {
        sel = {
          x: Math.min(drag.startX, x),
          y: Math.min(drag.startY, y),
          w: Math.abs(x - drag.startX),
          h: Math.abs(y - drag.startY),
        };
      } else if (drag.mode === "move") {
        sel.x = Math.max(0, Math.min(window.innerWidth - sel.w, x - drag.offX));
        sel.y = Math.max(0, Math.min(window.innerHeight - sel.h, y - drag.offY));
      } else if (drag.mode === "resize") {
        const o = drag.orig;
        let { x: nx, y: ny, w: nw, h: nh } = o;
        const d = drag.handle;
        if (d.includes("e")) nw = o.w + (x - drag.startX);
        if (d.includes("s")) nh = o.h + (y - drag.startY);
        if (d.includes("w")) { nx = o.x + (x - drag.startX); nw = o.w - (x - drag.startX); }
        if (d.includes("n")) { ny = o.y + (y - drag.startY); nh = o.h - (y - drag.startY); }
        if (nw < 10) { if (d.includes("w")) nx -= 10 - nw; nw = 10; }
        if (nh < 10) { if (d.includes("n")) ny -= 10 - nh; nh = 10; }
        sel = {
          x: Math.max(0, Math.min(nx, window.innerWidth - 10)),
          y: Math.max(0, Math.min(ny, window.innerHeight - 10)),
          w: Math.min(nw, window.innerWidth),
          h: Math.min(nh, window.innerHeight),
        };
      }
      render();
      return;
    }
    if (!tool) drawLoupe(x, y);
    else hideLoupe();
  });

  window.addEventListener("mouseup", (e) => {
    if (strokeStart && tool) {
      const s = strokeStart;
      strokeStart = null;
      if (tool === "mosaic") bakeMosaic(s.x, s.y, e.clientX, e.clientY);
      // rect/pen/arrow already drawn on the live canvas
      render();
      return;
    }
    if (drag) {
      const wasPending = drag.mode === "new-pending";
      drag = null;
      if (!sel || sel.w <= 4 || sel.h <= 4) {
        // A pending (never-moved) press outside keeps the confirmed
        // selection; a real drag that ended tiny clears it.
        if (!wasPending) sel = null;
        render();
      } else {
        // Mouse released with a valid region: size is now locked,
        // toolbar sits on the selection ready for the confirm click.
        hideLoupe();
        render();
      }
    }
  });

  app.addEventListener("dblclick", () => { if (sel) void confirmAction("copy"); });
  app.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (sel && sel.w > 4 && sel.h > 4) void confirmAction("copy");
    else close("cancel");
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (tool) setTool(null);
      else close("cancel");
    } else if (e.key === "Enter") {
      void confirmAction("copy");
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      void confirmAction("copy");
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void confirmAction("save");
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undoStroke();
    }
  });

  img.addEventListener("error", () => { imgReady = false; });

  let seenSeq = 0;
  function handleShow(payload) {
    if (!payload?.dataUrl) return;
    // Re-show of the previous frame (main reveals instantly, then
    // swaps in a fresh capture): just clear the old selection.
    if (payload.reset) {
      reset();
      if (imgReady) hint.style.display = "block";
      return;
    }
    const seq = typeof payload.seq === "number" ? payload.seq : 0;
    if (seq && seq <= seenSeq) return;
    if (seq) seenSeq = seq;
    // Fresh frame arriving while the user is already selecting on
    // the previous frame: swap the image WITHOUT clearing the
    // selection (identical display geometry, coordinates stay valid).
    const hadSelection = !!sel || !!drag || !!strokeStart;
    imgReady = false;
    img.onload = () => {
      imgReady = true;
      setupCanvases();
      if (hadSelection && sel) {
        render();
      } else {
        reset();
        hint.style.display = "block";
      }
    };
    img.src = payload.dataUrl;
  }
  bridge?.onScreenshotShow?.(handleShow);
  // Pull the latest frame in case main pushed before this listener
  // was registered (first-open race), and signal readiness so main
  // stops waiting.
  bridge
    ?.screenshotReady?.()
    .then((p) => { if (p) handleShow(p); })
    .catch(() => {});
  // Direct open (dev preview without main): nothing to capture.
  reset();
})();
