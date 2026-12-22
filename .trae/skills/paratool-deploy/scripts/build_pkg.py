# -*- coding: utf-8 -*-
"""生成 ParaTool 部署源包（LF / 无 BOM），输出 SOURCE_DIR=<临时目录>。
用法: python build_pkg.py [工作区路径]   默认工作区 = 当前 cwd
"""
import os, sys, shutil, uuid

WS = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
TMP = os.environ.get("TEMP", os.path.expanduser("~"))
SITE_FILES = [
    "index.html", "independent3.html",
    "styles.css", "app.js", "independent.js", "independent3.js", "stats.js",
]

src = os.path.join(TMP, "trae-deploy-" + uuid.uuid4().hex)
os.makedirs(src, exist_ok=True)
print("SOURCE_DIR=" + src)


def wb(rel, text):
    p = os.path.join(src, rel.replace("/", os.sep))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "wb") as f:
        f.write(text.encode("utf-8"))


# 站点文件（二进制拷贝，保持原样）
public = os.path.join(src, "public")
os.makedirs(public, exist_ok=True)
for fn in SITE_FILES:
    shutil.copyfile(os.path.join(WS, fn), os.path.join(public, fn))
print("copied %d site files" % len(SITE_FILES))

# server.mjs
shutil.copyfile(os.path.join(WS, "server.mjs"), os.path.join(src, "server.mjs"))

# 文本配置（必须 LF / 无 BOM，用 wb 写）
wb("package.json",
   '{\n  "name": "paratool",\n  "version": "1.0.0",\n  "private": true,\n'
   '  "type": "module",\n  "main": "server.mjs",\n'
   '  "scripts": { "start": "node server.mjs" }\n}\n')
wb("build.sh", '#!/bin/sh\nset -eu\nmkdir -p dist\ncp server.mjs run.sh dist/\ncp -R public dist/public\nchmod 755 dist/run.sh\n')
wb("run.sh", '#!/bin/sh\nexec node server.mjs\n')
wb("execution-config.json",
   '{\n  "schema_version": 1,\n'
   '  "build": { "runtime_key": "nodejs20", "build_script": "build.sh", "output_dir": "dist", "environment": {}, "timeout_seconds": 3600 },\n'
   '  "runtime": { "runtime_key": "nodejs20", "start_script": "run.sh", "port": 8000, "environment": {} }\n}\n')

# 校验 shell 脚本为 LF / 无 BOM
for rel in ("build.sh", "run.sh"):
    with open(os.path.join(src, rel), "rb") as f:
        data = f.read()
    assert b"\r" not in data, rel + " contains CR (must be LF)"
    assert not data.startswith(b"\xef\xbb\xbf"), rel + " has BOM"
    assert data.startswith(b"#!/bin/sh"), rel + " missing shebang"
print("build.sh/run.sh OK (LF, no BOM)")
