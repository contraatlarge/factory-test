-- 工厂测试记录系统 - PostgreSQL 建表脚本
-- 执行方式：在 RDS 控制台或 psql 中运行本脚本（库需预先创建）

-- 产品型号（可新建/修改）
CREATE TABLE IF NOT EXISTS products (
  id          BIGSERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 测试项目（可新建/修改/删除）
-- input_mode: serial=串口自动读 | scan=扫码输入 | keyboard=按键判定 | manual=手填
CREATE TABLE IF NOT EXISTS test_items (
  id          BIGSERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  unit        TEXT,
  spec_min    DOUBLE PRECISION,
  spec_max    DOUBLE PRECISION,
  input_mode  TEXT NOT NULL DEFAULT 'serial',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 产品型号 与 测试项目：多对多（一个产品可选多个测试项，带排序）
CREATE TABLE IF NOT EXISTS product_test_items (
  product_id   BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  test_item_id BIGINT NOT NULL REFERENCES test_items(id) ON DELETE CASCADE,
  sort_order   INT NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, test_item_id)
);

-- 产品实例（物理产品）：内部唯一ID 与 SN 一一对应但不相同
CREATE TABLE IF NOT EXISTS product_instances (
  id           BIGSERIAL PRIMARY KEY,          -- 内部唯一 ID（系统用，不印在产品上）
  product_id   BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  sn           TEXT NOT NULL UNIQUE,            -- 序列号（二维码内容，产线可见）
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_instances_sn ON product_instances(sn);

-- 测试记录（一次测试一条）
CREATE TABLE IF NOT EXISTS records (
  id                    BIGSERIAL PRIMARY KEY,
  product_id            BIGINT NOT NULL REFERENCES products(id),
  product_instance_id   BIGINT REFERENCES product_instances(id),
  device_id             TEXT,
  source                TEXT,                    -- serial / scan / keyboard / manual
  tested_at             TIMESTAMPTZ NOT NULL,    -- 测试发生时间（以后端服务器时间为准）
  uploaded_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_records_tested_at ON records(tested_at DESC);
CREATE INDEX IF NOT EXISTS idx_records_product   ON records(product_id);

-- 该次测试各项目的实测值
CREATE TABLE IF NOT EXISTS record_values (
  id            BIGSERIAL PRIMARY KEY,
  record_id     BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  test_item_id  BIGINT NOT NULL REFERENCES test_items(id),
  value         TEXT,
  result        TEXT NOT NULL DEFAULT 'PASS'     -- PASS / FAIL
);
CREATE INDEX IF NOT EXISTS idx_record_values_record ON record_values(record_id);
CREATE INDEX IF NOT EXISTS idx_record_values_item   ON record_values(test_item_id);
