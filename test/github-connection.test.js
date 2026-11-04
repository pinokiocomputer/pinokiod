const assert = require('node:assert/strict')
const test = require('node:test')

const Server = require('../server')

test('GitHub connection comes from the Pinokio GitHub login, with the caller options passed through', async () => {
  const stored = { connected: true, saved: true, login: 'octocat', display: 'github.com: octocat', source: 'pinokio' }
  let received
  const connection = await Server.prototype.get_github_connection.call({
    kernel: { githubAuth: { connection: async (options) => { received = options; return stored } } }
  }, { timeout: 2500 })
  assert.deepEqual(connection, stored)
  assert.equal(received.timeout, 2500)
})
