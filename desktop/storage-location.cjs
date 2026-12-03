'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {createServer} = require('node:net');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const runFile = promisify(execFile);
const {readReadingProject} = require('./project-location.cjs');

const realpath = fs.realpathSync.native;
const stat = filename => fs.statSync(filename, {throwIfNoEntry: false});
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

function classifyReadingStorage(directory, currentRoot, programRoot) {
  if (!path.isAbsolute(directory) || !stat(directory)?.isDirectory()) throw Error('READING_STORAGE_INVALID');
  directory = realpath(directory);
  const current = stat(currentRoot)?.isDirectory() ? realpath(currentRoot) : currentRoot;
  if (samePath(directory, current)) return {kind: 'current', directory};
  const entries = fs.readdirSync(directory);
  if (entries.includes('project.json')) {
    try { return {kind: 'project', project: readReadingProject(directory), directory}; }
    catch { throw Error('READING_STORAGE_INVALID'); }
  }
  const program = programRoot && realpath(programRoot);
  for (let parent = directory; ; parent = path.dirname(parent)) {
    if (program && samePath(parent, program)) throw Error('READING_STORAGE_INVALID');
    if (parent !== directory &&
        (samePath(parent, current) || stat(path.join(parent, 'project.json'))?.isFile() ||
         stat(path.join(parent, 'companion-host', 'data', 'native-home.json'))?.isFile())) {
      throw Error('READING_STORAGE_INVALID');
    }
    if (path.dirname(parent) === parent) break;
  }
  if (!entries.length) return {kind: 'empty', directory};
  const host = path.join(directory, 'companion-host');
  const data = path.join(host, 'data');
  const nativeHome = path.join(host, 'dsh-home');
  try {
    // A client library owns a catalog and the native execution records bound
    // to it. Reject misplaced copies and third-party folders before startup.
    for (const location of [host, data, nativeHome]) {
      if (!stat(location)?.isDirectory() || !samePath(realpath(location), location)) throw Error();
    }
    const binding = JSON.parse(fs.readFileSync(path.join(data, 'native-home.json'), 'utf8'));
    if (binding?.schema !== 'yixu-native-home-v1' || !path.isAbsolute(binding.nativeHome) || !samePath(realpath(binding.nativeHome), nativeHome)) throw Error();
    if (!['sessions.sqlite', 'sessions.json'].some(name => stat(path.join(data, name))?.isFile())) throw Error();
    for (const name of ['desktop-browser', 'client-launcher', 'project-runtime-config']) {
      const location = path.join(directory, name);
      if (fs.lstatSync(location, {throwIfNoEntry: false}) && (!stat(location)?.isDirectory() || !samePath(realpath(location), location))) throw Error();
    }
  } catch { throw Error('READING_STORAGE_INVALID'); }
  return {kind: 'library', directory};
}

async function processStartedAfter(pid, writtenAt) {
  // The OS can recycle a PID while a discovery record survives a reboot or crash.
  // Release only on positive evidence that the current process postdates the record.
  try {
    if (process.platform === 'win32') {
      const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const query = `([DateTimeOffset]([System.Diagnostics.Process]::GetProcessById(${pid}).StartTime)).ToUnixTimeMilliseconds()`;
      const {stdout} = await runFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', query], {windowsHide: true, timeout: 5000});
      return Number(stdout.trim()) > writtenAt;
    }
    const {stdout} = await runFile('ps', ['-p', String(pid), '-o', 'lstart='], {env: {...process.env, LC_ALL: 'C', TZ: 'UTC'}, timeout: 5000});
    return Date.parse(stdout.trim() + ' GMT') > writtenAt;
  } catch { return false; }
}

async function assertPreviousDesktopClosed(directory) {
  let existing, writtenAt, handle;
  try {
    handle = await fs.promises.open(path.join(directory, 'agent-connection.json'), 'r');
    writtenAt = (await handle.stat()).mtimeMs;
    existing = JSON.parse(await handle.readFile('utf8'));
  }
  catch (error) { if (error.code === 'ENOENT') return; throw Error('READING_STORAGE_BUSY'); }
  finally { await handle?.close(); }
  if (existing?.schema !== 'yixu-desktop-agent-v1' || !Number.isSafeInteger(existing.pid) || existing.pid < 1) throw Error('READING_STORAGE_BUSY');
  try { process.kill(existing.pid, 0); }
  catch (error) { if (error.code === 'ESRCH') return; }
  if (await processStartedAfter(existing.pid, writtenAt)) return;
  throw Error('READING_STORAGE_BUSY');
}

// The stable Electron lock arbitrates ordinary launches. This per-folder OS
// lock also excludes isolated launches while that folder is being selected,
// before the backend creates its catalog or publishes its agent connection.
async function reserveReadingStorage(directory) {
  const canonical = realpath(directory);
  const id = createHash('sha256').update(process.platform === 'win32' ? canonical.toLowerCase() : canonical).digest('hex').slice(0, 32);
  const name = 'yixu-reading-storage-' + id;
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : process.platform === 'linux' ? '\0' + name : path.join(os.tmpdir(), name + '.sock');
  const server = createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, () => { server.removeListener('error', reject); resolve(); });
  }).catch(error => { throw error.code === 'EADDRINUSE' ? Error('READING_STORAGE_BUSY') : error; });
  server.unref();
  const release = () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  try { await assertPreviousDesktopClosed(canonical); }
  catch (error) { await release(); throw error; }
  return release;
}

module.exports = {classifyReadingStorage, reserveReadingStorage};
