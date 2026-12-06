const test = require("node:test")
const assert = require("node:assert/strict")
const Api = require("../kernel/api")

async function failedKernelCall(request) {
  const api = Object.create(Api.prototype)
  api.kernel = {
    shell: { init: async () => {} },
    template: { render: (value) => value, istemplate: () => false, flatten: (value) => value },
  }
  api.running = {}
  api.running_paths = {}
  api.resolveMethod = async () => ({ method: "test" })
  api.run = async () => { throw new Error("installation failed") }
  let packet
  api.ondata = (event) => { packet = event }
  await api.process(request)
  return packet
}

test("kernel install errors are sent to the requesting session", async () => {
  const packet = await failedKernelCall({ id: "/pinokio/install", method: "kernel.bin.install" })
  assert.equal(packet.id, "/pinokio/install")
  assert.equal(packet.type, "error")
  assert.match(packet.data, /installation failed/)
})

test("kernel errors without an explicit id use the method id", async () => {
  const packet = await failedKernelCall({ method: "kernel.bin.install" })
  assert.equal(packet.id, "kernel.bin.install")
  assert.equal(packet.type, "error")
})
