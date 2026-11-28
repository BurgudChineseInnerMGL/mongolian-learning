/** 删库重来：npm run reset-db */
import { rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dbPath = process.env.DB_PATH ?? resolve(here, '../data/app.db')

for (const suffix of ['', '-wal', '-shm']) {
  rmSync(dbPath + suffix, { force: true })
}

console.log('已删除数据库文件：' + dbPath)
