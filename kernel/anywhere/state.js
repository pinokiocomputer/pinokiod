const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')

module.exports = async function writeJson(file, value) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await fs.promises.writeFile(temporary, JSON.stringify(value, null, 2), { flag: 'wx' })
    await fs.promises.rename(temporary, file)
  } finally {
    await fs.promises.rm(temporary, { force: true }).catch(() => {})
  }
}
