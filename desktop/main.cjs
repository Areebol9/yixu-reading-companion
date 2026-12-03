'use strict';
const {app, BrowserWindow, dialog, ipcMain, Menu, Tray, nativeImage, shell} = require('electron');
const {spawn} = require('node:child_process');
const {existsSync, statSync, mkdirSync, createWriteStream, openSync, readFileSync, realpathSync, writeFileSync, renameSync, rmSync} = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {pathToFileURL} = require('node:url');
const {clientPaths, desktopInstanceProfile, runtimePaths, saveDesktopDataRoot} = require('./runtime.cjs');
const {readReadingProject, selectedReadingProject, saveReadingProjectSelection, readingProjectEnvironment} = require('./project-location.cjs');
const {classifyReadingStorage, reserveReadingStorage} = require('./storage-location.cjs');
const appearancePresets = require('../src/workbench/appearance-presets.json');
app.setName('宜序伴读');
app.setAppUserModelId('org.yixu.reading-companion');
let language = 'zh-CN', languageSelected = false;
const normalizeLanguage = value => typeof value === 'string' && /^en(?:-|$)/i.test(value) ? 'en' : 'zh-CN';
const t = (zh, en) => language === 'en' ? en : zh;
const appTitle = () => t('宜序伴读', 'Yixu Reading Companion');
const integratedTitleBar = process.platform === 'win32';
const startingPage = path.join(__dirname, 'starting.html');
const startingURL = pathToFileURL(startingPage).href;
const defaultAppearance = {theme: 'coast', illustrations: true};
const isAppearanceTheme = value => typeof value === 'string' && Object.hasOwn(appearancePresets, value);
const titleBarColors = ({title, text}) => ({color: title, symbolColor: text, height: 34});
function loadAppearance(filename) {
  let saved;
  try { saved = JSON.parse(readFileSync(filename, 'utf8')); }
  catch { return defaultAppearance; }
  return {
    theme: isAppearanceTheme(saved?.theme) ? saved.theme : defaultAppearance.theme,
    illustrations: typeof saved?.illustrations === 'boolean' ? saved.illustrations : defaultAppearance.illustrations,
  };
}
function saveAppearance(filename, appearance) {
  const pending = filename + '.' + randomUUID() + '.pending';
  try {
    writeFileSync(pending, JSON.stringify(appearance) + '\n', {flag: 'wx', mode: 0o600, flush: true});
    renameSync(pending, filename);
  } finally {
    rmSync(pending, {force: true});
  }
}
const initiallyHeadless = (process.argv.includes('--headless') || process.argv.includes('--yixu-headless')) && !process.argv.includes('--show');
function projectIntentFromArgs(argv) {
  const directory = argv.find(value => value.startsWith('--yixu-open-project='));
  const request = argv.find(value => value.startsWith('--yixu-project-request='));
  const requestId = request?.slice('--yixu-project-request='.length);
  return directory ? {action: 'open-project', directory: directory.slice('--yixu-open-project='.length), requestId} : argv.includes('--yixu-local-library') ? {action: 'local-library', requestId} : null;
}
const launchProjectIntent = projectIntentFromArgs(process.argv);
// This is an app mode; Chromium's native --headless would prevent later GUI display.
app.commandLine.removeSwitch('headless');
const root = path.resolve(__dirname, '..');
const launchEnv = {...process.env};
let config;
try {
  for (const [option, key, directory] of [
    ['data-dir', 'YIXU_DATA_DIR', true],
    ['book-project-root', 'YIXU_BOOK_PROJECT_ROOT', true],
    ['node-exe', 'YIXU_NODE_EXE', false],
    ['port', 'YIXU_PORT', false],
  ]) {
    const prefix = `--yixu-${option}=`;
    const argument = process.argv.find(value => value.startsWith(prefix));
    if (argument === undefined) continue;
    const value = argument.slice(prefix.length);
    if (directory && (!path.isAbsolute(value) || !statSync(value, {throwIfNoEntry: false})?.isDirectory())) throw Error(`启动目录暂不可用：${value}`);
    launchEnv[key] = value;
  }
  if (launchEnv.YIXU_DATA_DIR) config = clientPaths(root, launchEnv);
  // Keep the installed client's lock and give explicitly separate data its own lock.
  const home = app.getPath('home');
  const instanceProfile = desktopInstanceProfile(home, config?.dataRoot, launchEnv);
  if (instanceProfile !== desktopInstanceProfile(home)) app.setAppUserModelId('org.yixu.reading-companion.development');
  mkdirSync(instanceProfile, {recursive: true});
  app.setPath('userData', instanceProfile);
  if (!app.requestSingleInstanceLock({show: !initiallyHeadless, project: launchProjectIntent})) app.quit();
  else {
    config ??= clientPaths(root, launchEnv);
    mkdirSync(config.profile, {recursive: true});
    try { const saved = JSON.parse(readFileSync(path.join(config.profile, 'interface-language.json'), 'utf8')); if (saved.language === 'en' || saved.language === 'zh-CN') { language = saved.language; languageSelected = true; } } catch { /* First launch uses the system language. */ }
    app.setPath('userData', config.profile); app.setPath('sessionData', config.profile);
    run(path.join(instanceProfile, 'interface-appearance.json'));
  }
} catch (error) {
  app.whenReady().then(() => { language = normalizeLanguage(app.getLocale()); if (initiallyHeadless) console.error(error.message); else dialog.showErrorBox(t('宜序伴读启动未完成', 'Yixu Reading Companion Could Not Start'), error.message); app.exit(1); });
}
function run(appearanceFile) {
  let appearance = loadAppearance(appearanceFile);
  const developerMode = process.argv.includes('--developer');
  let openRequested = !initiallyHeadless, readerReady = false;
  let window, child, childExit, tray, readyURL, startupFailed = false, quitting = false, allowQuit = false, closing = false, statusTimer, switching = false, readingProject;
  let startupStatus = {phase: 'starting', message: ''};
  let startupFinished = false, deferredProjectIntent, projectRequest = {};
  let storagePickerOpen = false, pendingDraftFlush, activeApplicationMenu;
  const requests = new Map(), autoRequests = new Map();
  const storageReservations = new Map();
  const storageKey = directory => {
    const canonical = realpathSync.native(directory);
    return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  };
  const browserStorageKey = storageKey(config.dataRoot);
  function state() { return {visible: !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized(), focused: !!window && !window.isDestroyed() && window.isFocused(), minimized: !!window && !window.isDestroyed() && window.isMinimized(), headless: !openRequested, trayAvailable: !!tray && !tray.isDestroyed(), readerReady, developerMode, readingProjectOpen: !!readingProject, switching, startupFailed, projectSelectionRequestId: projectRequest.id, projectSelectionError: projectRequest.error}; }
  function publish() { if (window && !window.isDestroyed()) window.webContents.send('yixu:window-state-changed', state()); }
  function showWindow() { openRequested = true; if (!window || window.isDestroyed()) return; if (window.isMinimized()) window.restore(); window.show(); window.focus(); cancelBackgroundExit(); publish(); }
  function cancelBackgroundExit() { if (statusTimer) clearInterval(statusTimer); statusTimer = undefined; }
  function destroyTray() { if (tray) { tray.destroy(); tray = undefined; } cancelBackgroundExit(); }
  function updateMenus() {
    const items = [
      {id: 'file', label: t('文件', 'File'), submenu: [
        {label: t('指定阅读存档位置…', 'Choose Reading Storage Location…'), enabled: startupFinished && !switching && !quitting, click: () => void chooseReadingStorageLocation().catch(reportStorageError)},
        {label: t('打开书籍文件夹', 'Open Book Folder'), enabled: !switching && !quitting, click: () => void chooseAndOpenReadingProject()},
        {label: t('返回本机书架', 'Return to Local Library'), enabled: !switching && !quitting, click: () => { try { acceptReadingProject(null); } catch (error) { void reportStorageError(error); } }},
        {type: 'separator'},
        {label: t('打开本机存档位置', 'Open Local Library Folder'), click: () => shell.openPath(config.dataRoot)},
        {label: t('设置…', 'Settings…'), accelerator: 'CommandOrControl+,', enabled: !!readyURL && !switching && !quitting, click: () => {
          if (readyURL && !switching && !quitting && window.webContents.getURL() === readyURL) window.webContents.send('yixu:application-settings-requested');
        }},
        {type: 'separator'},
        {label: t('暂停后台处理', 'Pause Background Work'), enabled: !switching, click: pauseBackground},
        {label: t('保存并退出', 'Save and Quit'), enabled: !switching, click: () => exitGracefully()},
      ]},
      {id: 'view', label: t('视图', 'View'), submenu: [
        {role: 'reload', label: t('刷新', 'Reload'), enabled: !switching && !quitting},
        {role: 'resetZoom', label: t('实际大小', 'Actual Size')},
        {role: 'zoomIn', label: t('放大', 'Zoom In')},
        {role: 'zoomOut', label: t('缩小', 'Zoom Out')},
        {role: 'togglefullscreen', label: t('全屏', 'Full Screen')},
        ...(developerMode ? [{role: 'toggleDevTools', label: t('开发者工具', 'Developer Tools')}] : []),
      ]},
    ];
    // For a hidden Windows title bar, Electron registers accelerators without drawing a menu bar.
    Menu.setApplicationMenu(Menu.buildFromTemplate(items));
    if (tray) { tray.setToolTip(appTitle()); tray.setContextMenu(Menu.buildFromTemplate([{label: t('打开宜序伴读', 'Open Yixu Reading Companion'), click: showWindow}, {label: t('保存并退出', 'Save and Quit'), click: () => exitGracefully()}])); }
  }
  function ensureTray() {
    if (!tray) {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'app-icon-32.png')));
      updateMenus();
      tray.on('double-click', showWindow); tray.on('click', showWindow);
    }
  }
  function hideWindow() { openRequested = false; cancelBackgroundExit(); ensureTray(); window?.hide(); publish(); }
  function background() {
    ensureTray(); window.hide(); publish();
    if (!statusTimer) statusTimer = setInterval(async () => {
      try { if (!busy(await rpc('status'))) await exitGracefully(false); } catch { /* Keep a reachable tray when saving failed. */ }
    }, 2500);
  }
  function handleNativeControl(message, sender) {
    if (typeof message.id !== 'string' || !sender.connected) return;
    const respond = value => sender.send({type: 'native-response', id: message.id, value});
    if (message.action === 'status') return respond({...state(), quitting});
    if (message.action === 'open-project' || message.action === 'local-library') {
      try { return respond(acceptReadingProject(message.action === 'local-library' ? null : message.data?.directory)); }
      catch (error) { return sender.send({type: 'native-response', id: message.id, error: error.message}); }
    }
    if (message.action === 'open') {
      showWindow();
      const deadline = Date.now() + 3000;
      const confirm = () => {
        const current = state();
        if (current.visible) return respond({...current, accepted: true});
        if (Date.now() >= deadline) return child?.connected && child.send({type: 'native-response', id: message.id, error: '暂时无法确认阅读窗口是否已打开，请查看窗口状态后再操作。'});
        setTimeout(confirm, 25);
      };
      confirm(); return;
    }
    if (message.action === 'start-auto-reading') {
      if (switching || quitting) return sender.send({type: 'native-response', id: message.id, error: t('正在保存阅读记录，请稍候。', 'Reading records are being saved. Please wait.')});
      if (!readyURL || !window || window.isDestroyed()) return child.send({type: 'native-response', id: message.id, error: '阅读页面尚未就绪。'});
      if (!readerReady) return child.send({type: 'native-response', id: message.id, error: '阅读页面正在准备，请稍后启动自动阅读。'});
      if (autoRequests.size) return child.send({type: 'native-response', id: message.id, error: '正在启动自动阅读，请等待完成。'});
      const id = randomUUID();
      const finish = result => {
        const pending = autoRequests.get(id); if (!pending) return;
        clearTimeout(pending.timer); autoRequests.delete(id);
        if (child?.connected) child.send({type: 'native-response', id: message.id, ...(result.ok ? {value: result} : {error: result.error || '自动阅读启动未完成。'})});
      };
      const timer = setTimeout(() => finish({ok: false, error: '暂时无法确认自动阅读是否已启动，请查看当前状态后再操作。'}), 90000);
      autoRequests.set(id, {timer, finish});
      const dispatch = () => { if (autoRequests.has(id)) window.webContents.send('yixu:auto-reading-request', {id, settings: message.data}); };
      if (window.webContents.isLoading()) window.webContents.once('did-finish-load', dispatch); else dispatch();
      return;
    }
    if (message.action === 'archive-changed') { if (!switching && !quitting) window?.webContents.reload(); return respond({...state(), accepted: true}); }
    if (message.action === 'hide') {
      hideWindow();
      return respond({...state(), accepted: true});
    }
    if (message.action === 'quit') {
      if (switching) return sender.send({type: 'native-response', id: message.id, error: t('正在切换阅读存档，请稍后再退出。', 'Reading storage is changing. Wait for it to finish before quitting.')});
      respond({accepted: true, quitting: true});
      setImmediate(() => void exitGracefully(false));
      return;
    }
    child.send({type: 'native-response', id: message.id, error: '未知原生窗口操作。'});
  }
  function rpc(action) {
    if (!child?.connected) return Promise.reject(Error(t('后台服务连接已中断；存档保持，请重新打开客户端检查。', 'The background service is disconnected. Your saved data is retained. Reopen the app to check.')));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = action === 'shutdown' ? undefined : setTimeout(() => { requests.delete(id); reject(Error(t('后台状态暂时未返回，请稍后重试。', 'The background service has not returned its status. Please try again shortly.'))); }, 15000);
      requests.set(id, {resolve, reject, timer, child}); child.send({type: 'control', id, action});
    });
  }
  function busy(value) {
    return value.hosts.some(host => {
      const life = host;
      if (!life) return true;
      return life.busy === true || !['ready', 'closed'].includes(life.phase) || life.activeCommands > 0 || life.transfers > 0 || life.inFlight > 0 || life.following === true;
    });
  }
  async function exitGracefully(foreground = true) {
    if (quitting || switching || storagePickerOpen) return;
    quitting = true;
    if (foreground) showWindow();
    window?.setTitle(startupFailed ? t('正在退出 · 宜序伴读', 'Quitting · Yixu Reading Companion') : t('正在等待回复并保存，请稍候 · 宜序伴读', 'Waiting for Replies and Saving · Yixu Reading Companion')); window?.setProgressBar(2);
    window?.webContents.send('yixu:lifecycle-status', {phase: 'saving', message: t('正在等待已发出的回复并保存，完成后自动退出。', 'Waiting for pending replies and saving. The app will quit when finished.')});
    window?.setEnabled(false);
    try {
      await flushReadingDrafts();
      if (child?.connected) await rpc('shutdown');
      const ended = childExit ? await childExit : {code: 0}; if (ended.code !== 0 && !startupFailed) throw Error(t('后台服务未正常退出，原存档已保留。', 'The background service did not exit normally. Your saved reading data is retained.'));
      window?.webContents.session.flushStorageData();
      destroyTray(); allowQuit = true; app.quit();
    } catch (error) {
      window?.setEnabled(true);
      quitting = false; closing = false; if (openRequested) showWindow(); window?.setProgressBar(-1); window?.setTitle(appTitle());
      const message = error.message === 'READING_STORAGE_DRAFTS' ? storageError(error) : error.message;
      window?.webContents.send('yixu:lifecycle-status', {phase: 'error', message});
      if (!openRequested) { console.error('保存退出尚未完成：' + message); return; }
      await dialog.showMessageBox(window, {type: 'error', title: t('保存退出尚未完成', 'Save and Quit Could Not Finish'), message, detail: t('窗口和原记录保持，请检查后台状态后再次退出。', 'Your window and records are retained. Check background activity, then try quitting again.'), buttons: [t('返回客户端', 'Return to App')]});
    }
  }
  async function pauseBackground(item) {
    if (quitting || switching) return;
    item.enabled = false;
    try {
      await rpc('pause');
      window?.setTitle(t('后台已暂停，正在等待回复并保存 · 宜序伴读', 'Background Paused, Saving Replies · Yixu Reading Companion'));
      window?.webContents.send('yixu:lifecycle-status', {phase: 'paused', message: t('后台已暂停。已发出的回复仍会接收并保存；点击阅读界面的“继续伴读”可继续。', 'Background work is paused. Pending replies will still be received and saved. Select Resume Companion in the reading view to continue.')});
    } catch (error) {
      showWindow();
      await dialog.showMessageBox(window, {type: 'error', title: t('暂停后台尚未完成', 'Background Work Could Not Pause'), message: error.message, buttons: [t('返回客户端', 'Return to App')]});
    } finally { item.enabled = true; }
  }
  async function requestClose() {
    if (quitting || closing || switching || storagePickerOpen) return;
    closing = true;
    try {
      if (!child || child.exitCode !== null) { quitting = true; allowQuit = true; app.quit(); return; }
      if (initiallyHeadless) { closing = false; hideWindow(); return; }
      if (!openRequested) { closing = false; await exitGracefully(false); return; }
      const status = await rpc('status');
      if (!busy(status)) { closing = false; await exitGracefully(); return; }
      const {response} = await dialog.showMessageBox(window, {type: 'question', title: t('仍有后台工作', 'Background Work Is Still Running'), message: t('伙伴仍在回应或整理阅读内容。', 'Your companion is still replying or organizing reading material.'), detail: t('留在后台会继续处理，完成后自动退出；保存并退出会停止新增处理，等待已发出的回复并保存后退出。', 'Continue in Background keeps processing and quits when finished. Save and Quit stops new work, waits for pending replies, saves, and then quits.'), buttons: [t('留在后台处理', 'Continue in Background'), t('保存并退出', 'Save and Quit'), t('返回阅读', 'Return to Reading')], defaultId: 0, cancelId: 2, noLink: true});
      closing = false;
      if (response === 0) background();
      else if (response === 1) await exitGracefully();
    } catch (error) { closing = false; showWindow(); await dialog.showMessageBox(window, {type: 'error', title: t('暂时无法确认后台状态', 'Background Status Is Unavailable'), message: error.message, buttons: [t('返回客户端', 'Return to App')]}); }
  }
  function setStartupStatus(phase, message) {
    startupStatus = {phase, message};
    window?.webContents.send('yixu:lifecycle-status', startupStatus);
  }
  function projectChoiceError() {
    return Error(t('请选取保存有书籍和阅读记录的文件夹。', 'Choose the folder that contains the book and its saved reading records.'));
  }
  const storageBusy = () => t('正在保存、打开存档或启动阅读，请等待当前操作完成。', 'Saving, opening reading storage, or starting reading is in progress. Wait for it to finish.');
  function storageError(error) {
    switch (error?.message) {
      case 'READING_STORAGE_INVALID': return t('请选择空文件夹、已有阅读存档文件夹，或包含阅读记录的书籍文件夹。', 'Choose an empty folder, an existing library folder, or a book folder with saved reading records.');
      case 'READING_STORAGE_BUSY': return t('这个存档位置已被另一宜序伴读窗口使用。请在原窗口保存并退出后再选。', 'Another Yixu Reading Companion window is using this location. Save and quit there, then choose it again.');
      case 'READING_STORAGE_SELECTION_CHANGED': return t('记住的存档位置已变化。请重新打开客户端查看当前选择。', 'The saved storage location changed. Reopen the app to check the current selection.');
      case 'READING_STORAGE_DRAFTS': return t('草稿尚未保存到当前存档，输入保持。请稍后再试。', 'Drafts are still pending in this window. Try again when they finish saving.');
      default: return t('阅读存档暂时无法打开，请检查文件夹是否可访问及存档是否完整。', 'The reading storage could not be opened. Check that the folder is accessible and the library is complete.');
    }
  }
  async function reportStorageError(error, localizedMessage = error.message) {
    if (!openRequested) { console.error(localizedMessage); return; }
    await dialog.showMessageBox(window, {type: 'error', title: t('阅读存档操作尚未完成', 'Reading Storage Could Not Be Changed'), message: localizedMessage, buttons: [t('返回客户端', 'Return to App')]});
  }
  function assertCanSwitch() {
    if (quitting || closing || switching || storagePickerOpen || autoRequests.size) throw Error(storageBusy());
  }
  async function chooseReadingProjectDirectory(current) {
    const selected = await dialog.showOpenDialog(window, {title: t('打开书籍文件夹', 'Open Book Folder'), ...(typeof current === 'string' && path.isAbsolute(current) ? {defaultPath: current} : {}), properties: ['openDirectory'], buttonLabel: t('打开文件夹', 'Open Folder')});
    return selected.canceled ? null : selected.filePaths[0] ?? null;
  }
  async function chooseAndOpenReadingProject() {
    try { const selected = await chooseReadingProjectDirectory(readingProject?.directory); if (selected) acceptReadingProject(selected); }
    catch { await dialog.showMessageBox(window, {type: 'error', title: t('书籍文件夹暂时无法打开', 'Book Folder Could Not Open'), message: projectChoiceError().message, buttons: [t('返回客户端', 'Return to App')]}); }
  }
  function acceptReadingProject(directory, requestId) {
    assertCanSwitch();
    let project;
    try { project = directory === null ? null : readReadingProject(directory); }
    catch { throw projectChoiceError(); }
    projectRequest = {id: requestId};
    if (!project && !readingProject && !startupFailed && !existsSync(path.join(config.dataRoot, 'project-selection.json'))) return {accepted: true, localLibrary: true};
    beginStorageSwitch();
    // The acknowledgement is queued before shutdown. Graceful server close also
    // waits for the accepted agent HTTP response to finish.
    setImmediate(() => void switchReadingLocation({project}));
    return {accepted: true, switching: true};
  }
  async function chooseReadingStorageLocation() {
    assertCanSwitch();
    if (!startupFinished) throw Error(storageBusy());
    let selected;
    storagePickerOpen = true;
    try {
      selected = await dialog.showOpenDialog(window, {title: t('选择阅读存档位置', 'Choose Reading Storage Location'), defaultPath: readingProject?.directory ?? config.dataRoot, properties: ['openDirectory', 'createDirectory'], buttonLabel: t('使用此文件夹', 'Use This Folder')});
    } finally { storagePickerOpen = false; }
    const directory = selected.filePaths[0];
    if (selected.canceled || !directory) return {outcome: 'cancelled'};
    assertCanSwitch();
    let candidate;
    try { candidate = classifyReadingStorage(directory, config.dataRoot, root); }
    catch (error) { throw Error(storageError(error)); }
    if (candidate.kind === 'current') {
      if (!readingProject && !startupFailed) return {outcome: 'unchanged'};
      acceptReadingProject(null);
    } else if (candidate.kind === 'project') {
      if (candidate.directory === readingProject?.directory && !startupFailed) return {outcome: 'unchanged'};
      acceptReadingProject(candidate.directory);
    } else {
      if (launchEnv.YIXU_DATA_DIR) throw Error(t('此窗口使用单独存档。请从桌面打开日常客户端，再更改记住的存档位置。', 'This window uses a separate library. Open the app from its usual shortcut to change your saved location.'));
      beginStorageSwitch();
      projectRequest = {};
      setImmediate(() => void switchReadingLocation({candidate}));
    }
    return {outcome: 'switching'};
  }
  function beginStorageSwitch() {
    switching = true;
    cancelBackgroundExit();
    window?.setEnabled(false);
    updateMenus();
    publish();
  }
  function finishStorageSwitch() {
    switching = false;
    window?.setProgressBar(-1);
    window?.setEnabled(true);
    if (openRequested && window?.isVisible()) window.focus();
    updateMenus();
    publish();
  }
  function flushReadingDrafts() {
    if (!readyURL || !readerReady || window?.webContents.getURL() !== readyURL) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const finish = ok => {
        clearTimeout(timer);
        pendingDraftFlush = undefined;
        if (ok) resolve(); else reject(Error('READING_STORAGE_DRAFTS'));
      };
      const timer = setTimeout(() => finish(false), 15000);
      pendingDraftFlush = {id, finish};
      window.webContents.send('yixu:flush-reading-storage', id);
    });
  }
  async function stopReadingServer() {
    if (child?.connected) await rpc('shutdown');
    if (childExit) {
      const ended = await childExit;
      if (ended.code !== 0 && !startupFailed) throw Error('HOST_NOT_SAVED');
    }
    child = undefined; childExit = undefined; readyURL = undefined; readerReady = false;
    window?.webContents.session.flushStorageData();
  }
  async function holdReadingStorage(dataRoot) {
    const key = storageKey(dataRoot);
    if (!storageReservations.has(key)) storageReservations.set(key, await reserveReadingStorage(dataRoot));
  }
  async function releaseInactiveStorage() {
    const retained = new Set([browserStorageKey]);
    for (const directory of [config.dataRoot, readingProject?.directory]) {
      if (!directory) continue;
      try { retained.add(storageKey(directory)); }
      catch { /* The volume can have become unavailable during the operation. */ }
    }
    for (const [key, release] of storageReservations) if (!retained.has(key)) {
      storageReservations.delete(key);
      await release().catch(error => console.error(error.message));
    }
  }
  async function switchReadingLocation({candidate, project}) {
    const previous = config, previousProject = readingProject;
    let target = config, stopped = false;
    setStartupStatus('saving', t('正在等待回复并保存当前阅读记录…', 'Waiting for replies and saving current reading records…'));
    window?.setProgressBar(2);
    try {
      if (candidate) {
        await holdReadingStorage(candidate.directory);
        if (classifyReadingStorage(candidate.directory, previous.dataRoot, root).kind !== candidate.kind) throw Error('READING_STORAGE_INVALID');
        project = selectedReadingProject(candidate.directory);
        target = runtimePaths(root, candidate.directory, launchEnv);
      }
      if (project) await holdReadingStorage(project.directory);
      await flushReadingDrafts();
      await stopReadingServer();
      stopped = true;
      config = target;
      readingProject = project;
      setStartupStatus('starting', t('正在打开所选阅读存档…', 'Opening the selected reading storage…'));
      await window.loadFile(startingPage);
      await startServer(project);
      if (candidate) saveDesktopDataRoot(previous.dataRoot, target.dataRoot);
      else saveReadingProjectSelection(target.dataRoot, project);
    } catch (error) {
      const message = storageError(error);
      try {
        if (stopped) {
          await stopReadingServer();
          config = previous;
          readingProject = previousProject;
          await startServer(previousProject);
        }
        setStartupStatus('error', message);
      } catch (recoveryError) { failed(recoveryError); }
      projectRequest.error = message;
      await releaseInactiveStorage();
      finishStorageSwitch();
      await reportStorageError(error, message);
      return;
    }
    await releaseInactiveStorage();
    finishStorageSwitch();
  }
  function failed(error) {
    startupFailed = true; readyURL = undefined; readerReady = false;
    const message = error?.message === 'READING_STORAGE_BUSY' ? storageError(error) : t('暂时无法打开阅读存档。可重新选择书籍文件夹，或返回本机书架。', 'Reading storage could not be opened. Choose a book folder again or return to your local library.');
    projectRequest.error = message;
    window?.setTitle(t('阅读存档暂时无法打开 · 宜序伴读', 'Reading Storage Could Not Open · Yixu Reading Companion')); window?.setProgressBar(-1);
    setStartupStatus('error', message);
    if (window && !window.isDestroyed()) void window.loadFile(startingPage).then(() => setStartupStatus('error', message)).catch(() => {});
    if (!openRequested) console.error(message);
    updateMenus(); publish();
  }
  async function startServer(project) {
    await holdReadingStorage(config.dataRoot);
    if (project) await holdReadingStorage(project.directory);
    const bundledNode = path.join(root, 'runtime', 'node', 'node.exe');
    const node = launchEnv.YIXU_NODE_EXE || (existsSync(bundledNode) ? bundledNode : launchEnv.npm_node_execpath);
    if (!node || !existsSync(node)) throw Error('NODE_RUNTIME_UNAVAILABLE');
    const logs = path.join(config.dataRoot, 'client-launcher'); mkdirSync(logs, {recursive: true});
    const output = createWriteStream(path.join(logs, 'desktop-host.log'), {fd: openSync(path.join(logs, 'desktop-host.log'), 'a')});
    output.on('error', error => console.error(error.message));
    const serverChild = spawn(node, ['--experimental-transform-types', path.join(__dirname, 'server.mjs')], {cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: {...launchEnv, YIXU_DESKTOP: '1', YIXU_DEVELOPER_MODE: developerMode ? '1' : '0', YIXU_PORT: String(config.port), YIXU_BOOK_PROJECT_ROOT: launchEnv.YIXU_BOOK_PROJECT_ROOT || path.join(app.getPath('documents'), '宜序伴读', '书籍工程'), ...readingProjectEnvironment(config.dataRoot, project)}});
    child = serverChild; startupFailed = false;
    childExit = new Promise(resolve => serverChild.once('close', (code, signal) => resolve({code, signal})));
    serverChild.stdout.pipe(output, {end: false}); serverChild.stderr.pipe(output, {end: false});
    return new Promise((resolve, reject) => {
      let settled = false;
      const rejectStartup = () => { if (!settled) { settled = true; reject(Error('READING_SERVICE_UNAVAILABLE')); } else if (!quitting && !switching && child === serverChild) failed(); };
      serverChild.on('message', message => {
        if (message.type === 'native-control') { handleNativeControl(message, serverChild); return; }
        if (message.type === 'ready') {
          if (child !== serverChild) return;
          readyURL = message.url;
          window.loadURL(readyURL).then(() => { if (!settled) { settled = true; startupFailed = false; setStartupStatus('ready', ''); publish(); resolve(); } }).catch(rejectStartup);
        } else if (message.type === 'fatal') rejectStartup();
        else if (message.type === 'response') { const request = requests.get(message.id); if (!request || request.child !== serverChild) return; clearTimeout(request.timer); requests.delete(message.id); message.error ? request.reject(Error(message.error)) : request.resolve(message.value); }
      });
      serverChild.once('error', rejectStartup);
      serverChild.once('close', () => output.end());
      serverChild.once('exit', () => {
        for (const [id, request] of requests) if (request.child === serverChild) { clearTimeout(request.timer); requests.delete(id); request.reject(Error(t('后台服务已退出。', 'The background service has exited.'))); }
        if (!settled || !quitting && !switching) rejectStartup();
      });
    });
  }
  function receiveProjectIntent(intent) {
    try { acceptReadingProject(intent.action === 'local-library' ? null : intent.directory, intent.requestId); }
    catch {
      projectRequest = {id: intent.requestId, error: projectChoiceError().message};
      if (readyURL) { setStartupStatus('error', projectRequest.error); publish(); }
      else failed();
    }
  }
  app.on('second-instance', (_event, _argv, _cwd, intent) => {
    if (intent?.project) { if (startupFinished) receiveProjectIntent(intent.project); else deferredProjectIntent = intent.project; }
    if (intent?.show === true) showWindow();
  });
  app.on('activate', showWindow);
  app.on('before-quit', event => { if (!allowQuit) { event.preventDefault(); if (!quitting) requestClose(); } });
  app.on('window-all-closed', () => { if (allowQuit) app.quit(); });
  app.whenReady().then(async () => {
    if (!languageSelected) language = normalizeLanguage(app.getLocale());
    const palette = appearancePresets[appearance.theme];
    window = new BrowserWindow({
      width: 1440, height: 960, minWidth: 960, minHeight: 640, title: appTitle(), icon: path.join(__dirname, 'assets', 'app-icon.ico'), backgroundColor: palette.sidebar, show: false,
      ...(integratedTitleBar ? {titleBarStyle: 'hidden', titleBarOverlay: titleBarColors(palette)} : {}),
      webPreferences: {preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false, devTools: developerMode},
    });
    ensureTray();
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.session.setPermissionCheckHandler(() => false);
    const trustedRenderer = (event, expected = readyURL || startingURL) => {
      const source = event.senderFrame;
      return !!source && !window.isDestroyed() && event.sender === window.webContents && source === window.webContents.mainFrame && source.url === expected;
    };
    ipcMain.handle('yixu:popup-application-menu', (event, group, x, y) => {
      if (!integratedTitleBar || !trustedRenderer(event) || (group !== 'file' && group !== 'view') || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) throw Error('窗口菜单请求无效。');
      const zoom = window.webContents.getZoomFactor();
      const left = Math.round(x * zoom), top = Math.round(y * zoom);
      const {width, height} = window.getContentBounds();
      if (left >= width || top >= height) throw Error('窗口菜单位置无效。');
      if (!window.isVisible() || window.isMinimized() || !window.isEnabled() || switching || quitting) return;
      if (activeApplicationMenu) return activeApplicationMenu;
      const submenu = Menu.getApplicationMenu()?.getMenuItemById(group)?.submenu;
      if (!submenu) return;
      // Screen scaling is handled by Electron; menu offsets are in content-relative DIP.
      activeApplicationMenu = new Promise(resolve => submenu.popup({window, x: left, y: top, callback: resolve})).finally(() => { activeApplicationMenu = undefined; });
      return activeApplicationMenu;
    });
    ipcMain.handle('yixu:get-language', event => {
      if (!trustedRenderer(event)) throw Error('窗口来源不符。');
      return {language};
    });
    ipcMain.handle('yixu:get-appearance', event => {
      if (!trustedRenderer(event)) throw Error('窗口来源不符。');
      return appearance;
    });
    ipcMain.handle('yixu:set-appearance', (event, value) => {
      if (!readyURL || !trustedRenderer(event, readyURL)) throw Error('窗口来源不符。');
      if (!isAppearanceTheme(value?.theme) || typeof value?.illustrations !== 'boolean') throw Error(t('外观设置无效。', 'Invalid appearance settings.'));
      if (appearance.theme !== value.theme || appearance.illustrations !== value.illustrations) {
        const next = {theme: value.theme, illustrations: value.illustrations};
        saveAppearance(appearanceFile, next);
        appearance = next;
      }
      const selectedPalette = appearancePresets[appearance.theme];
      if (integratedTitleBar) window.setTitleBarOverlay(titleBarColors(selectedPalette));
      window.setBackgroundColor(selectedPalette.sidebar);
      return appearance;
    });
    ipcMain.handle('yixu:get-startup-palette', event => {
      if (!trustedRenderer(event, startingURL)) throw Error('窗口来源不符。');
      const {title, text, sidebar} = appearancePresets[appearance.theme];
      return {title, text, sidebar};
    });
    ipcMain.handle('yixu:set-language', (event, value) => {
      if (!trustedRenderer(event) || (value !== 'zh-CN' && value !== 'en')) throw Error('界面语言无效。');
      mkdirSync(config.profile, {recursive: true});
      const languageFile = path.join(config.profile, 'interface-language.json');
      const pendingFile = languageFile + '.tmp';
      writeFileSync(pendingFile, JSON.stringify({language: value}) + '\n'); renameSync(pendingFile, languageFile);
      language = value; languageSelected = true;
      updateMenus();
      if (!quitting && !startupFailed) window.setTitle(appTitle());
      return {language};
    });
    ipcMain.handle('yixu:window-state', event => {
      if (!trustedRenderer(event)) throw Error('窗口来源不符。');
      return state();
    });
    ipcMain.handle('yixu:startup-status', event => {
      if (!trustedRenderer(event)) throw Error('窗口来源不符。');
      return startupStatus;
    });
    ipcMain.handle('yixu:choose-reading-storage-location', event => {
      if (!trustedRenderer(event)) throw Error('窗口来源不符。');
      return chooseReadingStorageLocation();
    });
    ipcMain.handle('yixu:reading-storage-flushed', (event, id, ok) => {
      if (!trustedRenderer(event) || event.senderFrame.url !== readyURL || typeof ok !== 'boolean' || pendingDraftFlush?.id !== id) return;
      pendingDraftFlush.finish(ok);
    });
    ipcMain.handle('yixu:choose-reading-project-directory', async(event, current) => {
      if (!trustedRenderer(event)) throw Error('窗口来源不符。');
      return chooseReadingProjectDirectory(current);
    });
    ipcMain.handle('yixu:open-reading-project-directory', (event, directory) => {
      if (!trustedRenderer(event)) throw Error('窗口来源不符。');
      return acceptReadingProject(directory);
    });
    ipcMain.handle('yixu:use-local-library', event => {
      if (!trustedRenderer(event)) throw Error('窗口来源不符。');
      return acceptReadingProject(null);
    });
    ipcMain.handle('yixu:choose-project-directory',async(event,current)=>{
      if(!trustedRenderer(event))throw Error('窗口来源不符。');
      const selected=await dialog.showOpenDialog(window,{title:t('选择书籍副本的存放位置','Choose Where to Save the Book Copy'),...(typeof current==='string'&&path.isAbsolute(current)?{defaultPath:current}:{}),properties:['openDirectory','createDirectory'],buttonLabel:t('保存到此文件夹','Save in This Folder')});
      return selected.canceled?null:selected.filePaths[0]??null;
    });
    ipcMain.handle('yixu:open-source-file-directory',async(event,filename)=>{
      if(!trustedRenderer(event)||typeof filename!=='string'||!path.isAbsolute(filename))throw Error(t('原文文件位置无效。','Invalid source file location.'));
      const error=await shell.openPath(path.dirname(filename));if(error)throw Error(error);
    });
    ipcMain.handle('yixu:auto-reader-ready', (event, ready) => {
      if (!trustedRenderer(event) || !readyURL || event.senderFrame.url !== readyURL || typeof ready !== 'boolean') throw Error('阅读页面就绪通知来源不符。');
      readerReady = ready; return {accepted: true};
    });
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) readerReady = false; });
    ipcMain.handle('yixu:auto-reading-result', (event, id, result) => {
      if (!trustedRenderer(event) || !readyURL || event.senderFrame.url !== readyURL) throw Error('无法确认自动阅读结果来自当前阅读窗口。');
      if (typeof id !== 'string' || typeof result?.ok !== 'boolean' || (result.error !== undefined && typeof result.error !== 'string')) throw Error('无法处理自动阅读返回的结果。');
      const pending = autoRequests.get(id); if (!pending) throw Error('该自动阅读启动请求已结束，请核对当前状态。');
      pending.finish({ok: result.ok, ...(result.error ? {error: result.error.slice(0, 2000)} : {})});
      return {accepted: true};
    });
    for (const event of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) window.on(event, publish);
    window.on('close', event => { if (!allowQuit) { event.preventDefault(); if (!quitting) requestClose(); } });
    window.webContents.on('did-finish-load', publish);
    window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    window.webContents.on('will-navigate', (event, url) => {
      const expected = readyURL || startingURL;
      if (url !== expected) event.preventDefault();
    });
    updateMenus();
    await window.loadFile(startingPage); if (openRequested) showWindow();
    try {
      if (launchProjectIntent) {
        projectRequest = {id: launchProjectIntent.requestId};
        readingProject = launchProjectIntent.action === 'local-library' ? null : readReadingProject(launchProjectIntent.directory);
        saveReadingProjectSelection(config.dataRoot, readingProject);
      } else readingProject = selectedReadingProject(config.dataRoot);
      await startServer(readingProject);
    } catch (error) { failed(error); }
    finally { startupFinished = true; updateMenus(); if (deferredProjectIntent) receiveProjectIntent(deferredProjectIntent); }
  }).catch(error => { if (openRequested) dialog.showErrorBox(t('宜序伴读启动未完成', 'Yixu Reading Companion Could Not Start'), error.message); else console.error(error.message); quitting = true; allowQuit = true; app.quit(); });
}
