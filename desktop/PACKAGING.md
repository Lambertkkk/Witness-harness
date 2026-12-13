# 打包分发（Windows）

## 方案

- **渲染层**：`pnpm run build` 产出的 `dist/`，由 Electron `loadFile` 加载（非 dev）。
- **服务端**：`llm-harness` 先 `pnpm run build` 产出 `dist/server/cli.js`；
  打包时 `scripts/stage-server.mjs` 把它的 `dist` + 生产依赖
  （解引用 pnpm 软链，排除 vitest/tsx 等开发依赖）拷到 `build/server/`，
  electron-builder 以 `extraResources` 放进 `<resources>/server`。
- **启动**：`electron/main.cjs` 在 `app.isPackaged` 时用自身 Electron 二进制
  （`ELECTRON_RUN_AS_NODE=1`）跑 `<resources>/server/dist/server/cli.js`，
  不再依赖同级目录布局。原生模块 `node-pty` 的 `.node` 文件在资源目录里，不进 asar；
  它 staging 到 `external/node-pty` 而非 `node_modules/node-pty`，因为
  electron-builder 会把 extraResources 里的 `node_modules` 目录静默丢弃
  （实测安装版缺失导致终端 Cannot find module）——服务端先裸名加载、
  失败再按 `../../external/node-pty` 相对路径加载，主进程同时注入
  `NODE_PATH`，且 `after-pack.cjs` 钩子在打包后自检该目录，缺失直接构建失败。
- **图标**：`pnpm run icon` 用纯 Node 脚本按 Logo 轨道环几何（三段断环 + 中心点）生成
  `build/icon.ico`（同时产出 `build/icon.png`），无第三方依赖。

## 操作

```powershell
# 1) 桌面端装新依赖（electron-builder）
cd C:\Users\liangyuan\code\witness-desktop
pnpm install

# 2) 生成图标（只需一次，产物 build/icon.ico 提交进仓）
pnpm run icon

# 3) 服务端先构建，再打包（staging 脚本会自动定位两种仓布局并报错提示）
cd C:\Users\liangyuan\code\llm-harness
pnpm run build
cd C:\Users\liangyuan\code\witness-desktop
pnpm run dist:win
```

产物在 `release/`：NSIS 安装包 `Witness Setup x.x.x.exe`。
`pnpm run pack` 只打 unpacked 目录（`--dir`），适合先验证能启动再打安装包。

注意：打包期间不要在另一个终端同时跑 `pnpm verify`/`pnpm run build`——两个构建
同写 `dist/` 会让 electron-builder 复制时撞上文件消失（ENOENT）。`electron-winstaller`
的构建脚本已在根目录 `pnpm-workspace.yaml` 的 `allowBuilds` 中批准（pnpm v12 不再读
package.json 的 `pnpm` 字段），`pnpm install` 后不应再出现 `ERR_PNPM_IGNORED_BUILDS`。
另外注意：带 `pnpm-workspace.yaml` 后本目录会被 pnpm 视为 workspace 根，克隆同步时
该文件也要带过去。

## 打包后真机验证（清单 P0-6 / P2-1）

1. 安装后启动，确认无白屏、左下角用户信息正常、连接状态为已连接
   （说明 staged 服务端被成功拉起）。
2. 发一轮真实对话、点开历史会话（回放截断提示是否符合预期）、终端敲命令、
   触发一次审批。
3. 卸载重装确认无残留进程（任务管理器无 witness-server 残留）。
4. 语音：设置里SenseVoice 模型状态为已下载（或点下载走完），麦克风
   说一句话确认实时文字上屏；确认 `<resources>/sherpa` 存在
   （`sherpa-onnx-node` + `sherpa-onnx-win-x64/sherpa-onnx.node`）。

## 已知边界

- 自动更新未接入（后置）；安装为 per-user（NSIS `perMachine: false`）。
- 仅 Windows x64；macOS/Linux 签名与图标（.icns/.png 尺寸集）后置，
  `build/icon.png` 已预生成可作起点。
- 版本号读 `package.json` 的 `version`，发版时改这一处即可。
