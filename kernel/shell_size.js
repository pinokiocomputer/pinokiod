// The size a new shell starts at.
//
// A script run carries one record of the page's terminal size, taken when the
// run was launched. Every step of the run starts a new shell from that record.
// A resize from the page reaches the shell that is running at that moment, but
// the record stayed as it was, so the next step's shell started at the size
// the page had at launch, however often it had changed since. The shell and
// the page then disagree about the width for that whole step. On Windows the
// console layer redraws the screen with its own width, so the output of a
// progress display comes out shifted or stair-stepped.
//
// So the record is kept current here: a resize is written into it, whether or
// not a shell is running to receive it (one that lands between two steps has
// none), and a shell takes its size from the record right before its console
// is created, which is after the setup work a resize can arrive during.

const crypto = require('crypto')

// shell id -> run record, for a resize that arrives while no shell with that
// id is running. An entry stays after its shell ends; that is the point.
const idle = new Map()
// Ids are not reused across runs, so the oldest are dropped past this many.
const MAX_IDLE = 500

const valid = (n) => Number.isInteger(n) && n > 0
const validSize = (size) => !!size && valid(size.cols) && valid(size.rows)

// The run record a shell was started under. A shell started outside a script
// run (a plain terminal) has none and is left alone throughout.
const recordOf = (params) => {
  const record = params && params.$parent && params.$parent.client
  return record && typeof record === "object" ? record : null
}

// Called once a starting shell has its id.
const track = (shell, params) => {
  const record = recordOf(params)
  if (!record) return
  idle.delete(shell.id)
  idle.set(shell.id, record)
  if (idle.size > MAX_IDLE) {
    idle.delete(idle.keys().next().value)
  }
}

// Called right before a shell's console is created: brings the shell to the
// run's current size if that changed since the step began.
const beforeSpawn = (shell) => {
  const record = recordOf(shell.params)
  if (!record) return
  // A step that sets its own size keeps it; it still belongs to the run.
  const own = shell.params.client
  const follows = !(own && (own.cols || own.rows))
  log.start(shell, record, follows)
  if (follows && validSize(record) && (record.cols !== shell.cols || record.rows !== shell.rows)) {
    shell.resize({ cols: record.cols, rows: record.rows })
  }
}

// A resize arrived for a shell id. `shell` is the running shell with that id,
// if there is one: its own run takes the new size. With no shell running, the
// run that last used the id does.
const resized = (id, size, shell) => {
  const record = shell ? recordOf(shell.params) : idle.get(id)
  const recorded = !!record && validSize(size)
  if (recorded) {
    record.cols = size.cols
    record.rows = size.rows
  }
  log.resize(id, size, !!shell, recorded)
}

// TEMPORARY DIAGNOSTIC — remove once the Windows 10 width reports are settled.
// One line when a script run's shell starts and one per resize, in the server
// output (logs/stdout.txt), to show where a shell's width and the page's part ways.
const TAG = "[term-size]"
// An id can hold a command line or a URL, so only a fingerprint of it is
// written: enough to tell which lines belong to the same shell.
const tag = (id) => crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 8)
const fmt = (size) => (size && (size.cols || size.rows)) ? `${size.cols}x${size.rows}` : "none"
const launched = new WeakSet()
const log = {
  start(shell, record, follows) {
    try {
      if (!launched.has(record)) {
        launched.add(record)
        console.log(`${TAG} launch id=${tag(shell.id)} page=${fmt(record)}`)
      }
      console.log(`${TAG} shell start id=${tag(shell.id)} step=${fmt(shell)} run=${fmt(record)} follows=${follows ? "yes" : "no"}`)
    } catch (_) {}
  },
  resize(id, size, running, recorded) {
    try {
      console.log(`${TAG} resize id=${tag(id)} size=${fmt(size)} shell=${running ? "yes" : "no"} run=${recorded ? "updated" : "none"}`)
    } catch (_) {}
  }
}

module.exports = { track, beforeSpawn, resized }
