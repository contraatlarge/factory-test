---
name: paratool-deploy
description: ParaTool 站点发布流程。当用户要求把 temp_20261122_01 工作区的前端改动部署上线、发布或更新 tsxelec.traesite.cn 时使用。覆盖 node 语法检查、python 生成 LF 无 BOM 部署包、trae-deploy create 与 wait、线上 HTTP 核验和出部署卡。不要用于其他站点或非部署任务。
---

# ParaTool 站点发布流程

把工作区 `C:\Users\Contra\Documents\Trae-CN\temp_20261122_01` 的 10 个站点文件（5 个 html + styles.css + app/independent/independent3/stats.js，外加 server.mjs）发布到线上站点 `tsxelec.traesite.cn`。

## 何时使用

用户说「发布 / 部署 / 上线 / 更新线上」且改动在本工作区时。改完代码后必须走完整流程再交付。

## 关键约束（踩坑点，必须遵守）

- **node 不在 bash PATH**：语法检查用迅雷自带 node：`"/c/Users/Contra/AppData/Local/Thunder Network/XLAcc/daemon/node.exe" --check <file>`
- **部署包必须 LF / 无 BOM**：用 python `open(path,"wb").write(text.encode("utf-8"))` 写 build.sh / run.sh / 所有文本文件。**禁止**用 PowerShell Set-Content（会产生 CRLF，导致远程 build.sh 报 BUILD_SCRIPT_FAILED）
- **部署 CLI 版本 0.0.58**：`C:\Users\Contra\.trae-cn\plugins\trae-remote-official\deployment\0.0.58\skills\deployment\bin\win32-x64\trae-deploy.exe`（0.0.43 目录还在但无 exe，不要用）
- **站点固定参数**：site-id `37lbhdri2jvnk4v6a46`，type `function-web`，app-tags `123,289`，runtime port 8000
- **部署命令的中文 title/description**：直接传 ASCII 标题最稳，避免 PowerShell 中文引号问题
- **沙箱文件权限提示**（File permission denied）不影响网络命令和 python 读工作区，可忽略
- **Edit 前必须先 Read**：遵守工具规则，Grep 不算 Read

## 发布步骤

1. **改代码 + 本地验证**
   - 改完三个 JS（app.js / independent.js / independent3.js，结构一致但行号不同）后，逐个 `node --check`
   - 涉及字节协议 / CRC / 编码逻辑时，写 python 脚本（放 `C:\Users\Contra\AppData\Local\Temp\`）复刻算法做字节级自测，全部 PASS 才进入部署

2. **生成部署包**：用本 skill 自带脚本
   ```
   python "C:\Users\Contra\Documents\Trae-CN\temp_20261122_01\.trae\skills\paratool-deploy\scripts\build_pkg.py"
   ```
   脚本输出 `SOURCE_DIR=<临时目录>`，内部已校验 build.sh / run.sh 为 LF 无 BOM。

3. **确认无 active deployment**（可选但推荐）：
   ```
   trae-deploy deployments list --site-id 37lbhdri2jvnk4v6a46
   ```
   最新的应为 status=9（终止）。

4. **创建部署**：
   ```
   trae-deploy deployments create --site-id 37lbhdri2jvnk4v6a46 --title "<ASCII 标题>" --description "<描述>" --type function-web --source-dir "<SOURCE_DIR>" --execution-config "<SOURCE_DIR>\execution-config.json" --app-tags 123,289
   ```
   从输出取 `deployment_id`。

5. **等待终止**：
   ```
   trae-deploy deployments wait --deployment-id <id>
   ```
   等到 `status=9`（成功）。约 40–60 秒。

6. **线上 HTTP 核验**：写 python 脚本 fetch `https://tsxelec.traesite.cn/<file>`，确认改动已上线（搜索关键字符串 / 正则匹配），且各页面 200。全部 PASS 才算成功。

7. **出部署卡**：用 ToolSearch 加载 `mcp_plugin_deployment_deployment_show_deployment_card`，然后 DeferExecuteTool 调用，传 site 数组（site_id、name「Lumen 产品落地页」、url、visibility public、deployment_id、source_size_bytes / assets / limits 从 wait 输出取）。

8. **清理临时文件**：删除 `C:\Users\Contra\AppData\Local\Temp\` 下的 `_build_pkg_*.py`、`_verify_*.py`、`trae-deploy-*` 目录。

## 字节协议自测模板（CRC / 编码改动时复用）

当改动涉及 crc16Modbus、tsx 载荷编码、尾部标记等，用 python 复刻验证。算法：
- crc16Modbus：多项式 0xA001，初值 0xFFFF，无最终异或
- tsx 编码：`payload[i] = (decoded[i] + (i & 0xFF)) & 0xFF`；解码反之

先写自测再部署，禁止跳过。
