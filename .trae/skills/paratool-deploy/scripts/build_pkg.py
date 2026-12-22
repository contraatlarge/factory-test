# -*- coding: utf-8 -*-
"""生成 factory-test 部署源包（强制 LF / 无 BOM），输出 SOURCE_DIR=<临时目录>。
用法: python build_pkg.py [工作区路径]   默认工作区 = 当前 cwd

打包内容（来自工作区）：
  根目录  : server.mjs, schema.sql, package.json, execution-config.json, build.sh, run.sh
  静态目录: public/  (index.html, app.js, styles.css)
所有文本文件统一归一化为 LF + 去 BOM；关键文件做存在性/内容校验。
"""
import os, sys, shutil, uuid, json

WS = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
TMP = os.environ.get("TEMP", os.path.expanduser("~"))

ROOT_FILES = ["server.mjs", "schema.sql", "package.json",
              "execution-config.json", "build.sh", "run.sh"]
PUBLIC_DIR = "public"

src = os.path.join(TMP, "trae-deploy-" + uuid.uuid4().hex)
os.makedirs(src, exist_ok=True)
print("SOURCE_DIR=" + src)


def norm_text(b):
    """去 BOM + 统一 LF，返回 bytes。"""
    if b.startswith(b"\xef\xbb\xbf"):
        b = b[3:]
    text = b.decode("utf-8")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return text.encode("utf-8")


def copy_norm(s, d):
    with open(s, "rb") as f:
        data = f.read()
    with open(d, "wb") as f:
        f.write(norm_text(data))


# 1. 根目录文本文件（归一化 LF / 去 BOM 后拷贝）
for fn in ROOT_FILES:
    s = os.path.join(WS, fn)
    if not os.path.exists(s):
        raise FileNotFoundError("workspace missing required file: " + s)
    copy_norm(s, os.path.join(src, fn))
print("copied %d root files (normalized LF, no BOM)" % len(ROOT_FILES))

# 2. public/ 静态目录（递归拷贝，同样归一化）
pub_src = os.path.join(WS, PUBLIC_DIR)
if not os.path.isdir(pub_src):
    raise FileNotFoundError("workspace missing public dir: " + pub_src)
pub_dst = os.path.join(src, PUBLIC_DIR)
for dirpath, dirnames, filenames in os.walk(pub_src):
    rel = os.path.relpath(dirpath, pub_src)
    dst_dir = os.path.join(pub_dst, rel) if rel != "." else pub_dst
    os.makedirs(dst_dir, exist_ok=True)
    for fn in filenames:
        copy_norm(os.path.join(dirpath, fn), os.path.join(dst_dir, fn))
n_pub = sum(len(files) for _, _, files in os.walk(pub_dst))
print("copied public/ (%d files, normalized)" % n_pub)

# 3. 校验 build.sh / run.sh：LF、无 BOM、有 shebang
for rel in ("build.sh", "run.sh"):
    with open(os.path.join(src, rel), "rb") as f:
        data = f.read()
    assert b"\r" not in data, rel + " contains CR (must be LF)"
    assert not data.startswith(b"\xef\xbb\xbf"), rel + " has BOM"
    assert data.startswith(b"#!/bin/sh"), rel + " missing shebang"
print("build.sh/run.sh OK (LF, no BOM, shebang)")

# 4. 校验 package.json 含 pg 依赖（pg 模式必需）
with open(os.path.join(src, "package.json"), "rb") as f:
    pj = json.loads(f.read().decode("utf-8"))
assert "pg" in (pj.get("dependencies") or {}), "package.json missing pg dependency"
print("package.json OK (pg@%s present)" % pj["dependencies"]["pg"])

# 5. 校验 schema.sql 存在且非空，且 build.sh 会把它打进 dist
assert os.path.getsize(os.path.join(src, "schema.sql")) > 0, "schema.sql empty/missing"
with open(os.path.join(src, "build.sh"), "rb") as f:
    bs = f.read().decode("utf-8")
assert "schema.sql" in bs, "build.sh does not copy schema.sql into dist"
print("schema.sql OK (present, build.sh packs it)")

# 6. 总览
total = sum(len(files) for _, _, files in os.walk(src))
print("\n部署包就绪: %s  (共 %d 个文件)" % (src, total))
