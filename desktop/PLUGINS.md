# Witness 插件（模型服务商）

插件是 `plugin.json` 清单目录。安装后，被声明的模型服务商会出现在
「设置 → 模型服务」与模型选择器中，用其端点与你的 API Key 调用
（额度按该 Key 所属平台的计费走）。

## 安装位置（二选一，重启或点插件面板刷新即可）

- 工作区：`<项目>/.harness/plugins/<name>/plugin.json`
- 用户级：`~/.witness/plugins/<name>/plugin.json`（所有项目可用）

## 本地登录插件（不随安装包分发）

仓库 `plugins/` 下的 trae/workbuddy 清单只是开发机上的本地副本，
**安装包不内置插件**：终端用户需把整个文件夹拷到上面任一安装位置
后才会出现在服务商名单里。

- `trae/`：复用本机 Trae 登录态直连插件（服务商 id `trae`；读取
  `~/.trae-cn/trae-jwt-token` 发往 `api.trae.cn`，消耗 Trae 账号额度）
- `workbuddy/`：复用本机 WorkBuddy 登录态直连插件（服务商 id `workbuddy`；
  读取 DSH vault 中的 accessToken 发往腾讯云 Copilot 端点）

登录态插件的 token 只在服务端本机读取、不经界面传输、不写日志；
登录文件不存在时面板会显示「未配置」，登录 Trae/WorkBuddy 后刷新即可。
端点路径在 `baseURL` 中，如与你的客户端版本不一致可直接改 `plugin.json`。

把整个文件夹拷到上面任一位置，再在 Witness 设置里选该服务商、填
API Key（或在服务端环境变量中配置同名变量），点「应用配置」后即可
在模型菜单选用。endpoint 或模型清单与你的控制台不一致时，直接改
`plugin.json` 里的 `baseURL` / `models` 即可。

## 清单格式

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "description": "一句话说明",
  "provider": {
    "id": "my-provider",
    "label": "显示名称",
    "baseURL": "https://api.example.com/v1",
    "defaultModel": "model-id",
    "keyEnv": "MY_API_KEY",
    "keyHint": "sk-...",
    "keyUrl": "https://example.com/keys",
    "models": [
      { "id": "model-id", "label": "model-id", "hint": "说明" }
    ],
    "auth": { "file": "~/.trae-cn/trae-jwt-token", "format": "raw" }
  }
}
```

`auth` 可选：声明本机登录文件的读取方式（`raw` = 整文件即 token；
`json` = 按 `field` 点路径取字段，默认 `accessToken`，文件路径支持
`*.json` 通配一个目录）。声明后 Key 可留空，服务端在发消息时读取。

没有 `provider` 的插件仅作清单展示。provider 的 id 只能是小写字母、
数字与连字符；服务端会校验并忽略不合法的声明。
