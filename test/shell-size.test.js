// The size a new shell starts at (kernel/shell_size.js): a script run's record
// of the page size is kept current by resizes, and each step's shell takes its
// size from it right before its console is created. The shells here are real
// Shell objects with a real terminal state, but no console process is started.
const assert = require('node:assert/strict')
const test = require('node:test')
const { Terminal } = require('@xterm/headless')

const ShellSize = require('../kernel/shell_size')
const Shell = require('../kernel/shell')
const Shells = require('../kernel/shells')

// the temporary log lines are not what is being tested
const quiet = (t) => t.mock.method(console, 'log', () => {})

// A shell as it is partway through starting: it has taken the size its step
// was given and has its id, and its console does not exist yet.
const startingShell = (id, params) => {
  const shell = new Shell({ bracketedPasteSupport: {} })
  shell.id = id
  shell.params = params
  shell.cols = params.cols
  shell.rows = params.rows
  shell.vt = new Terminal({ allowProposedApi: true, cols: shell.cols, rows: shell.rows })
  ShellSize.track(shell, params)
  return shell
}
// what a step hands its shell: the size copied when the step began, and its run
const step = (record, extra = {}) => Object.assign({ cols: record.cols, rows: record.rows, $parent: { client: record } }, extra)
const sizeOf = (shell) => ({ cols: shell.cols, rows: shell.rows })

test('a later step starts at the size of the last resize, not the launch size', (t) => {
  quiet(t)
  const record = { cols: 244, rows: 60 }
  const first = startingShell('run-1', step(record))
  ShellSize.beforeSpawn(first)
  assert.deepEqual(sizeOf(first), { cols: 244, rows: 60 })

  ShellSize.resized('run-1', { cols: 245, rows: 61 }, first)
  assert.deepEqual(record, { cols: 245, rows: 61 })

  // the step's other commands reuse the step's parameters, copied before the resize
  const second = startingShell('run-1', { cols: 244, rows: 60, $parent: { client: record } })
  ShellSize.beforeSpawn(second)
  assert.deepEqual(sizeOf(second), { cols: 245, rows: 61 })
  // the terminal state the server keeps for the shell follows too
  assert.deepEqual({ cols: second.vt.cols, rows: second.vt.rows }, { cols: 245, rows: 61 })
})

test('a resize with no shell running reaches the next step', (t) => {
  quiet(t)
  const record = { cols: 120, rows: 30 }
  ShellSize.beforeSpawn(startingShell('run-2', step(record)))

  // between two steps: the shell is gone, only its id is known
  ShellSize.resized('run-2', { cols: 90, rows: 25 }, null)

  const next = startingShell('run-2', { cols: 120, rows: 30, $parent: { client: record } })
  ShellSize.beforeSpawn(next)
  assert.deepEqual(sizeOf(next), { cols: 90, rows: 25 })
})

test('a resize that arrives while a shell is still setting up is not lost', (t) => {
  quiet(t)
  const record = { cols: 100, rows: 30 }
  // the shell has taken its size and its id, and is not findable yet
  const shell = startingShell('run-3', step(record))

  ShellSize.resized('run-3', { cols: 80, rows: 24 }, null)

  ShellSize.beforeSpawn(shell)
  assert.deepEqual(sizeOf(shell), { cols: 80, rows: 24 })
})

test('a step that sets its own size keeps it', (t) => {
  quiet(t)
  const record = { cols: 200, rows: 50 }
  const params = step(record, { client: { cols: 80, rows: 24 } })
  // the size the shell works out for itself when the step names one
  const shell = startingShell('run-4', Object.assign({}, params, { cols: 80, rows: 24 }))

  ShellSize.beforeSpawn(shell)
  assert.deepEqual(sizeOf(shell), { cols: 80, rows: 24 })

  // it still belongs to the run: a resize of it is what later steps start at
  ShellSize.resized('run-4', { cols: 150, rows: 40 }, shell)
  assert.deepEqual(record, { cols: 150, rows: 40 })
})

test('a resize updates the run of the shell it reached, also when two runs share an id', (t) => {
  quiet(t)
  const older = { cols: 100, rows: 30 }
  const newer = { cols: 100, rows: 30 }
  const live = startingShell('shared', step(older))
  // a second run starts a shell under the same id
  startingShell('shared', step(newer))

  ShellSize.resized('shared', { cols: 70, rows: 20 }, live)

  assert.deepEqual(older, { cols: 70, rows: 20 })
  assert.deepEqual(newer, { cols: 100, rows: 30 })
})

test('a long-lived shell still updates its run after many other shells have started', (t) => {
  quiet(t)
  const record = { cols: 100, rows: 30 }
  const live = startingShell('server', step(record))
  const other = { cols: 100, rows: 30 }
  for (let i = 0; i < 600; i++) {
    ShellSize.track({ id: `bulk-${i}` }, step(other))
  }

  ShellSize.resized('server', { cols: 133, rows: 33 }, live)
  assert.deepEqual(record, { cols: 133, rows: 33 })

  // ids with no shell running are remembered up to a limit, newest kept
  ShellSize.resized('bulk-0', { cols: 50, rows: 10 }, null)
  assert.deepEqual(other, { cols: 100, rows: 30 })
  ShellSize.resized('bulk-599', { cols: 50, rows: 10 }, null)
  assert.deepEqual(other, { cols: 50, rows: 10 })
})

test('a shell outside a script run is left alone', (t) => {
  quiet(t)
  for (const params of [{ cols: 132, rows: 43 }, { cols: 132, rows: 43, $parent: { path: '/x' } }]) {
    const shell = startingShell('plain', params)
    ShellSize.resized('plain', { cols: 10, rows: 10 }, null)
    ShellSize.beforeSpawn(shell)
    assert.deepEqual(sizeOf(shell), { cols: 132, rows: 43 })
    // and a resize of it while running has no record to touch
    ShellSize.resized('plain', { cols: 20, rows: 20 }, shell)
  }
})

test('a record without a usable size is not applied, and a bad resize is not stored', (t) => {
  quiet(t)
  const empty = { source: 'desktop' }
  const shell = startingShell('run-5', { cols: 100, rows: 30, $parent: { client: empty } })
  ShellSize.beforeSpawn(shell)
  assert.deepEqual(sizeOf(shell), { cols: 100, rows: 30 })

  const record = { cols: 100, rows: 30 }
  const live = startingShell('run-6', step(record))
  for (const bad of [undefined, {}, { cols: 0, rows: 30 }, { cols: '80', rows: 24 }, { cols: 80.5, rows: 24 }, { cols: 80 }]) {
    ShellSize.resized('run-6', bad, live)
    ShellSize.resized('run-6', bad, null)
  }
  assert.deepEqual(record, { cols: 100, rows: 30 })
})

test('a resize sent to the shells reaches the running shell and its run', (t) => {
  quiet(t)
  const shells = new Shells({})
  const record = { cols: 100, rows: 30 }
  const live = startingShell('live', step(record))
  shells.shells.push(live)

  shells.resize({ id: 'live', resize: { cols: 111, rows: 31 } })
  assert.deepEqual(sizeOf(live), { cols: 111, rows: 31 })
  assert.deepEqual(record, { cols: 111, rows: 31 })

  // between two steps no shell is running: the record still follows
  shells.shells.length = 0
  shells.resize({ id: 'live', resize: { cols: 99, rows: 29 } })
  assert.deepEqual(record, { cols: 99, rows: 29 })
})
