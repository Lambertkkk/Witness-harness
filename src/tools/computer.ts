/**
 * Computer-use tools (Windows): screenshot the primary display and drive
 * the mouse/keyboard through a generated Python helper (Pillow capture +
 * ctypes user32 injection), executed locally by the server. PowerShell
 * was tried first (WinForms + Add-Type P/Invoke) but Defender's AMSI
 * script-content scan blocks it outright on this machine
 * (ScriptContainedMaliciousContent) — even a screenshot-only script.
 * The screenshot JPEG is returned both as a saved file (visible in
 * Deliverables) and as an image block on the tool result, so a
 * vision-capable model can ground its next click in the coordinates it
 * actually saw; click coordinates are taken in screenshot-image pixels
 * and mapped back to screen pixels via the scale captured at
 * screenshot time.
 *
 * All actions except wait are approval-gated unless the session runs
 * in danger-full-access, mirroring bash's posture; in read-only mode
 * they are refused outright (including screenshot — the screen can
 * show password managers/chat windows). Windows only — other
 * platforms register no tools.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z, toJSONSchema } from "../core/zod.js";
import type { Config, ToolDef, ToolResult } from "../core/types.js";
import { refusalResult } from "./helpers.js";
import { cleanChildEnv } from "./env.js";

export type ComputerRunner = (
  action: string,
  env: Record<string, string>,
) => Promise<{ stdout: string }>;

const screenshotSchema = z.object({
  maxWidth: z
    .number()
    .int()
    .min(320)
    .max(3840)
    .optional()
    .describe("截图最大宽度（像素），默认 1280；屏幕更窄时不缩放"),
});
const clickSchema = z.object({
  x: z.number().describe("截图坐标系下的 X（像素）"),
  y: z.number().describe("截图坐标系下的 Y（像素）"),
  button: z.enum(["left", "right", "middle"]).optional().describe("按键，默认 left"),
  clicks: z.number().int().min(1).max(3).optional().describe("连击次数，默认 1"),
});
const moveSchema = z.object({
  x: z.number().describe("截图坐标系下的 X（像素）"),
  y: z.number().describe("截图坐标系下的 Y（像素）"),
});
const typeSchema = z.object({
  text: z.string().min(1).max(5000).describe("要输入的文本（经剪贴板粘贴，支持中文）"),
});
const keySchema = z.object({
  key: z
    .string()
    .describe("单键，如 enter/tab/esc/backspace/delete/space/上下左右/home/end/pageup/pagedown/f1-f12 或单个字母数字"),
});
const hotkeySchema = z.object({
  keys: z
    .array(z.string())
    .min(1)
    .max(4)
    .describe("组合键，如 [\"ctrl\",\"s\"]、[\"ctrl\",\"shift\",\"v\"]"),
});
const scrollSchema = z.object({
  delta: z
    .number()
    .int()
    .min(-50)
    .max(50)
    .describe("滚动量（格），正为向上滚、负为向下滚"),
  x: z.number().optional().describe("滚动位置 X（截图坐标），缺省为当前鼠标位置"),
  y: z.number().optional().describe("滚动位置 Y（截图坐标）"),
});
const waitSchema = z.object({
  ms: z.number().int().min(0).max(10000).describe("等待毫秒数（0-10000）"),
});

const PY_SCRIPT = `import os, sys, json, ctypes, time

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
kernel32.GlobalAlloc.restype = ctypes.c_void_p
kernel32.GlobalLock.restype = ctypes.c_void_p
user32.GetClipboardData.restype = ctypes.c_void_p
user32.SetClipboardData.restype = ctypes.c_void_p

VK = {
    "ENTER": 13, "TAB": 9, "ESC": 27, "ESCAPE": 27, "BACKSPACE": 8,
    "DELETE": 46, "SPACE": 32, "UP": 38, "DOWN": 40, "LEFT": 37, "RIGHT": 39,
    "HOME": 36, "END": 35, "PAGEUP": 33, "PAGEDOWN": 34, "SHIFT": 16,
    "CTRL": 17, "CONTROL": 17, "ALT": 18, "WIN": 91, "META": 91,
}

def vk_of(k):
    u = k.strip().upper()
    if u in VK:
        return VK[u]
    if len(u) == 1:
        return ord(u)
    if u[0] == "F" and u[1:].isdigit() and 1 <= int(u[1:]) <= 12:
        return 111 + int(u[1:])
    raise ValueError("unknown key: " + k)

def mouse(flags):
    user32.mouse_event(ctypes.c_uint(flags), 0, 0, 0, 0)

def key_event(vk, up=False):
    user32.keybd_event(ctypes.c_ubyte(vk), 0, ctypes.c_uint(2 if up else 0), 0)

CF_UNICODETEXT = 13

def read_clipboard():
    if not user32.OpenClipboard(None):
        return None
    try:
        if not user32.IsClipboardFormat(CF_UNICODETEXT):
            return None
        h = user32.GetClipboardData(CF_UNICODETEXT)
        if not h:
            return None
        p = kernel32.GlobalLock(ctypes.c_void_p(h))
        if not p:
            return None
        try:
            return ctypes.wstring_at(p)
        finally:
            kernel32.GlobalUnlock(ctypes.c_void_p(p))
    finally:
        user32.CloseClipboard()

def set_clipboard(text):
    if not user32.OpenClipboard(None):
        return
    try:
        user32.EmptyClipboard()
        data = (text + "\\0").encode("utf-16-le")
        h = kernel32.GlobalAlloc(0x0002, len(data))
        if not h:
            return
        p = kernel32.GlobalLock(ctypes.c_void_p(h))
        if p:
            ctypes.memmove(p, data, len(data))
            kernel32.GlobalUnlock(ctypes.c_void_p(p))
        user32.SetClipboardData(CF_UNICODETEXT, ctypes.c_void_p(h))
    finally:
        user32.CloseClipboard()

action = os.environ.get("CU_ACTION", "")

if action == "screenshot":
    from PIL import Image, ImageGrab
    out = os.environ["CU_OUT"]
    max_w = int(os.environ.get("CU_MAX_W", "1280"))
    img = ImageGrab.grab()
    sw, sh = img.size
    if sw > max_w:
        img = img.resize((max_w, round(sh * max_w / sw)), Image.LANCZOS)
    img.convert("RGB").save(out, "JPEG", quality=78)
    print(json.dumps({"width": img.size[0], "height": img.size[1], "screenWidth": sw, "screenHeight": sh}))
    sys.exit(0)

if action == "frontapp":
    hwnd = user32.GetForegroundWindow()
    name = ""
    if hwnd:
        pid = ctypes.c_ulong(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        h = kernel32.OpenProcess(0x1000, False, pid.value)
        if h:
            buf = ctypes.create_unicode_buffer(512)
            size = ctypes.c_ulong(512)
            if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                name = buf.value.rsplit("\\\\", 1)[-1]
            kernel32.CloseHandle(h)
    print(json.dumps({"app": name}))
    sys.exit(0)

if action in ("move", "click", "scroll"):
    user32.SetCursorPos(int(os.environ.get("CU_X", "0")), int(os.environ.get("CU_Y", "0")))

if action == "click":
    down, up = {"left": (2, 4), "right": (8, 16), "middle": (32, 64)}[os.environ.get("CU_BUTTON", "left")]
    for _ in range(int(os.environ.get("CU_CLICKS", "1"))):
        mouse(down)
        time.sleep(0.04)
        mouse(up)
        time.sleep(0.08)

if action == "scroll":
    delta = int(os.environ.get("CU_DELTA", "0")) * 120
    user32.mouse_event(ctypes.c_uint(0x0800), 0, 0, ctypes.c_uint(delta), 0)

if action == "type":
    prev = read_clipboard()
    try:
        set_clipboard(os.environ.get("CU_TEXT", ""))
        key_event(0x11)
        key_event(0x56)
        time.sleep(0.04)
        key_event(0x56, True)
        key_event(0x11, True)
        time.sleep(0.08)
    finally:
        if prev:
            set_clipboard(prev)

if action == "key":
    keys = [k for k in os.environ.get("CU_KEYS", "").split(",") if k]
    vks = [vk_of(k) for k in keys]
    for v in vks:
        key_event(v)
    time.sleep(0.04)
    for v in reversed(vks):
        key_event(v, True)
`;

type ShotState = { imgW: number; imgH: number; screenW: number; screenH: number };

export function buildComputerTools(
  _cfg: Config,
  runner?: ComputerRunner,
): ToolDef[] {
  if (process.platform !== "win32") return [];

  let lastShot: ShotState | null = null;

  // Python helper (Pillow + ctypes): PowerShell script files — even
  // screenshot-only ones — are blocked outright by Defender's AMSI
  // script-content scan on this machine (ScriptContainedMaliciousContent,
  // covering CopyFromScreen and keybd_event/mouse_event alike), so the
  // action layer runs as a .py file under the system python3 instead.
  //
  // Audit M1: the helper lives OUTSIDE the workspace (user temp runtime dir)
  // under a content-addressed name, is verified against its expected SHA-256
  // before EVERY run, and is rewritten atomically if missing/tampered. The old
  // in-workspace `.harness/computer-actions.py` could be overwritten by the
  // model via write_file (no approval) and then executed on the next screenshot.
  const PY_SCRIPT_HASH = createHash("sha256").update(PY_SCRIPT).digest("hex");
  const runtimeDir = join(tmpdir(), "witness-runtime");
  const pyScriptPath = join(
    runtimeDir,
    `computer-actions-${PY_SCRIPT_HASH.slice(0, 16)}.py`,
  );
  const ensureHelperScript = (): void => {
    try {
      if (existsSync(pyScriptPath)) {
        const current = readFileSync(pyScriptPath);
        if (
          createHash("sha256").update(current).digest("hex") === PY_SCRIPT_HASH
        ) {
          return;
        }
      }
    } catch {
      /* fall through and rewrite */
    }
    mkdirSync(runtimeDir, { recursive: true });
    const tmp = `${pyScriptPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, PY_SCRIPT, "utf8");
    renameSync(tmp, pyScriptPath);
  };
  const run: ComputerRunner =
    runner ??
    ((action, env) =>
      new Promise<{ stdout: string }>((resolve, reject) => {
        try {
          ensureHelperScript();
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
          return;
        }
        execFile(
          "python",
          ["-I", pyScriptPath],
          {
            // Same credential scrubbing as bash/run_script children:
            // the parent env carries API keys that must never reach
            // a helper a model-supplied action can read back.
            env: cleanChildEnv({ CU_ACTION: action, ...env }),
            timeout: 30000,
            windowsHide: true,
            maxBuffer: 1024 * 1024,
          },
          (err, stdout, stderr) => {
            if (err) {
              const detail = String(stderr || stdout || err.message).slice(0, 400);
              reject(new Error(detail || String(err.message ?? err)));
              return;
            }
            resolve({ stdout: String(stdout) });
          },
        );
      }));

  const mapPoint = (x: number, y: number): { x: number; y: number } => {
    if (!lastShot) return { x: Math.round(x), y: Math.round(y) };
    return {
      x: Math.round((x * lastShot.screenW) / lastShot.imgW),
      y: Math.round((y * lastShot.screenH) / lastShot.imgH),
    };
  };

  // Foreground-app identity for per-app approval scopes (DSH-style:
  // "始终允许" for clicking in one app must not blanket-allow clicks
  // in every app). Cached briefly — action sequences hit the same
  // window repeatedly; a stale name only widens to the fallback
  // scope for one extra prompt at most.
  let frontCache: { app: string; at: number } | null = null;
  const frontApp = async (): Promise<string> => {
    if (frontCache && Date.now() - frontCache.at < 3000) return frontCache.app;
    try {
      const { stdout } = await run("frontapp", {});
      const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
      const parsed = JSON.parse(line) as { app?: unknown };
      const app = typeof parsed.app === "string" ? parsed.app : "";
      frontCache = { app, at: Date.now() };
      return app;
    } catch {
      return "";
    }
  };
  const appScope = async (
    action: string,
    fallback: string,
    args: unknown,
  ): Promise<string> => {
    const app = await frontApp();
    // Remembering a foreground app must not approve different input on that
    // app: bind each remembered scope to the concrete action arguments too
    // (coordinates, key, text, delta...). Audit M2.
    const digest = createHash("sha256")
      .update(JSON.stringify(args ?? null))
      .digest("hex")
      .slice(0, 16);
    return `${action}:${app || fallback}:${digest}`;
  };

  const gate = async (
    ctx: Parameters<ToolDef["execute"]>[1],
    reason: string,
    // Lazy: per-app scopes need a frontapp spawn — never pay it when
    // the call is refused outright (read-only) or auto-allowed
    // (full access) without asking.
    scope?: string | (() => Promise<string>),
  ): Promise<ToolResult | null> => {
    if (ctx.permissionMode === "read-only") {
      return { content: `只读权限模式下禁止操作电脑（${reason}）`, isError: true };
    }
    if (ctx.permissionMode !== "danger-full-access") {
      const resolvedScope = typeof scope === "function" ? await scope() : scope;
      const ans = await ctx.askApproval(
        reason,
        resolvedScope ? { scope: resolvedScope } : undefined,
      );
      if (ans.decision !== "accept" && ans.decision !== "accept_session") {
        return refusalResult(ans, "操作电脑");
      }
    }
    return null;
  };

  const envNum = (v: number): string => String(Math.round(v));

  return [
    {
      name: "computer_screenshot",
      label: "屏幕截图",
      description:
        "截取主显示器画面并把图片回传给你看。返回值含图片尺寸与屏幕尺寸的缩放比，" +
        "后续 computer_click/move 的坐标请按截图里的像素位置给出。",
      parameters: toJSONSchema(screenshotSchema),
      parallel: false,
      category: "read",
      async execute(args: unknown, ctx): Promise<ToolResult> {
        const a = screenshotSchema.parse(args);
        const refusedShot = await gate(ctx, "截取屏幕画面并回传给模型查看", "screenshot");
        if (refusedShot) return refusedShot;
        const dir = join(ctx.workspaceRoot, ".harness", "screenshots");
        mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const out = join(dir, `computer-${stamp}.jpg`);
        let stdout: string;
        try {
          ({ stdout } = await run("screenshot", {
            CU_OUT: out,
            CU_MAX_W: String(a.maxWidth ?? 1280),
          }));
        } catch (e) {
          return { content: `截图失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
        if (!existsSync(out)) {
          return { content: "截图失败：未生成图片文件", isError: true };
        }
        let dims: ShotState | null = null;
        try {
          const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
          const parsed = JSON.parse(line) as {
            width?: number;
            height?: number;
            screenWidth?: number;
            screenHeight?: number;
          };
          if (parsed.width && parsed.height && parsed.screenWidth && parsed.screenHeight) {
            dims = {
              imgW: parsed.width,
              imgH: parsed.height,
              screenW: parsed.screenWidth,
              screenH: parsed.screenHeight,
            };
            lastShot = dims;
          }
        } catch {
          /* dims are advisory; coordinates then map 1:1 */
        }
        const data = readFileSync(out).toString("base64");
        ctx.onFileCreated?.(out);
        const scale = dims ? dims.screenW / dims.imgW : 1;
        return {
          content:
            `截图已保存到 ${out}` +
            (dims
              ? `（图片 ${dims.imgW}x${dims.imgH}，屏幕 ${dims.screenW}x${dims.screenH}，坐标缩放比 ${scale.toFixed(2)}；点击坐标请按图片像素给出）`
              : ""),
          images: [{ type: "image", data, mimeType: "image/jpeg" }],
          details: { path: out, ...(dims ?? {}) },
        };
      },
    },
    {
      name: "computer_click",
      label: "点击屏幕",
      description: "在屏幕坐标处点击鼠标（坐标以最近一次截图的图片像素为准）。需用户确认，除非当前为完全访问模式。",
      parameters: toJSONSchema(clickSchema),
      parallel: false,
      category: "execute",
      async execute(args: unknown, ctx): Promise<ToolResult> {
        const a = clickSchema.parse(args);
        const p = mapPoint(a.x, a.y);
        const button = a.button ?? "left";
        const clicks = a.clicks ?? 1;
        const refused = await gate(
          ctx,
          `在屏幕 (${p.x}, ${p.y}) ${button === "right" ? "右键" : button === "middle" ? "中键" : "左键"}${clicks > 1 ? `（${clicks} 连击）` : ""}`,
          () => appScope("click", "click", { ...a, x: p.x, y: p.y }),
        );
        if (refused) return refused;
        try {
          await run("click", {
            CU_X: envNum(p.x),
            CU_Y: envNum(p.y),
            CU_BUTTON: button,
            CU_CLICKS: String(clicks),
          });
          return { content: `已点击 (${p.x}, ${p.y})` };
        } catch (e) {
          return { content: `点击失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
      },
    },
    {
      name: "computer_move",
      label: "移动鼠标",
      description: "把鼠标移动到屏幕坐标（以最近一次截图的图片像素为准）。",
      parameters: toJSONSchema(moveSchema),
      parallel: false,
      category: "execute",
      async execute(args: unknown, ctx): Promise<ToolResult> {
        const a = moveSchema.parse(args);
        const p = mapPoint(a.x, a.y);
        const refusedMove = await gate(
          ctx,
          `移动鼠标到 (${p.x}, ${p.y})`,
          () => appScope("move", "move", { ...a, x: p.x, y: p.y }),
        );
        if (refusedMove) return refusedMove;
        try {
          await run("move", { CU_X: envNum(p.x), CU_Y: envNum(p.y) });
          return { content: `鼠标已移动到 (${p.x}, ${p.y})` };
        } catch (e) {
          return { content: `移动失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
      },
    },
    {
      name: "computer_type",
      label: "输入文本",
      description:
        "向当前焦点窗口输入文本（经剪贴板粘贴，支持中文，输入后还原原剪贴板内容）。需用户确认。",
      parameters: toJSONSchema(typeSchema),
      parallel: false,
      category: "execute",
      async execute(args: unknown, ctx): Promise<ToolResult> {
        const a = typeSchema.parse(args);
        const refused = await gate(
          ctx,
          `输入文本：${a.text.slice(0, 40)}${a.text.length > 40 ? "…" : ""}`,
          () => appScope("type", "type", a),
        );
        if (refused) return refused;
        try {
          await run("type", { CU_TEXT: a.text });
          return { content: "已输入文本" };
        } catch (e) {
          return { content: `输入失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
      },
    },
    {
      name: "computer_key",
      label: "按键",
      description: "按下单个按键，如 enter、tab、esc、backspace、delete、space、方向键、f1-f12。需用户确认。",
      parameters: toJSONSchema(keySchema),
      parallel: false,
      category: "execute",
      async execute(args: unknown, ctx): Promise<ToolResult> {
        const a = keySchema.parse(args);
        const refused = await gate(ctx, `按键 ${a.key}`, () => appScope("key", "key", a));
        if (refused) return refused;
        try {
          await run("key", { CU_KEYS: a.key });
          return { content: `已按键 ${a.key}` };
        } catch (e) {
          return { content: `按键失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
      },
    },
    {
      name: "computer_hotkey",
      label: "组合键",
      description: "按下组合键，如 ctrl+s、ctrl+shift+v、alt+tab。需用户确认。",
      parameters: toJSONSchema(hotkeySchema),
      parallel: false,
      category: "execute",
      async execute(args: unknown, ctx): Promise<ToolResult> {
        const a = hotkeySchema.parse(args);
        const refused = await gate(
          ctx,
          `快捷键 ${a.keys.join("+")}`,
          () => appScope("hotkey", "hotkey", a),
        );
        if (refused) return refused;
        try {
          await run("key", { CU_KEYS: a.keys.join(",") });
          return { content: `已按下 ${a.keys.join("+")}` };
        } catch (e) {
          return { content: `快捷键失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
      },
    },
    {
      name: "computer_scroll",
      label: "滚动屏幕",
      description: "在坐标处滚动鼠标滚轮；delta 为滚动格数，正向上、负向下。坐标缺省为当前鼠标位置。",
      parameters: toJSONSchema(scrollSchema),
      parallel: false,
      category: "execute",
      async execute(args: unknown, ctx): Promise<ToolResult> {
        const a = scrollSchema.parse(args);
        const p =
          a.x !== undefined && a.y !== undefined
            ? mapPoint(a.x, a.y)
            : lastShot
              ? { x: Math.round(lastShot.screenW / 2), y: Math.round(lastShot.screenH / 2) }
              : { x: 0, y: 0 };
        const refusedScroll = await gate(
          ctx,
          `滚动屏幕（${a.delta} 格）`,
          () => appScope("scroll", "scroll", { ...a, x: p.x, y: p.y }),
        );
        if (refusedScroll) return refusedScroll;
        try {
          await run("scroll", {
            CU_X: envNum(p.x),
            CU_Y: envNum(p.y),
            CU_DELTA: String(a.delta),
          });
          return { content: `已滚动 ${a.delta} 格` };
        } catch (e) {
          return { content: `滚动失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
      },
    },
    {
      name: "computer_wait",
      label: "等待",
      description: "等待指定毫秒数（界面动画/页面加载时暂停）。",
      parameters: toJSONSchema(waitSchema),
      parallel: false,
      category: "read",
      async execute(args: unknown, ctx): Promise<ToolResult> {
        const a = waitSchema.parse(args);
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, a.ms);
          ctx.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              reject(new Error("run aborted"));
            },
            { once: true },
          );
        });
        return { content: `已等待 ${a.ms}ms` };
      },
    },
  ];
}
