import { resolve } from 'node:path'
import { createApp } from './app.js'
import { openDatabase } from './db.js'

const db = openDatabase(process.env.WORKBENCH_DB_PATH)
const port = Number(process.env.PORT ?? 3001)
const server = createApp(db, resolve('dist/client'), { recoverInterrupted: true }).listen(port, '127.0.0.1', () => {
  console.log(`游戏管理工作台 API  http://127.0.0.1:${port}`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => db.close()))
}
