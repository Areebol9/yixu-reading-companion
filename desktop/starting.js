'use strict';
let currentStatus;
let english = false;
const desktop = window.yixuDesktop;
const titleBar = document.getElementById('titlebar');
const menuButtons = [...titleBar.querySelectorAll('button[data-menu]')];
async function applyAppearance() {
  const root = document.documentElement;
  try {
    const palette = await desktop?.getStartupPalette?.();
    if (palette) for (const name of ['title', 'text', 'sidebar']) root.style.setProperty('--startup-' + name, palette[name]);
  } catch (error) { console.error(error); }
  finally { root.dataset.appearanceReady = ''; }
}
void applyAppearance();
titleBar.hidden = !desktop?.integratedTitleBar;
for (const button of menuButtons) {
  button.addEventListener('click', async () => {
    if (menuButtons.some(item => item.getAttribute('aria-expanded') === 'true')) return;
    const {left, bottom} = button.getBoundingClientRect();
    button.setAttribute('aria-expanded', 'true');
    try { await desktop.popupApplicationMenu(button.dataset.menu, left, bottom); }
    catch (error) { console.error(error); }
    finally { button.setAttribute('aria-expanded', 'false'); }
  });
}
function showLanguage(language) {
  english = /^en(?:-|$)/i.test(language);
  document.documentElement.lang = english ? 'en' : 'zh-CN';
  document.title = english ? 'Yixu Reading Companion' : '宜序伴读';
  document.getElementById('app-name').textContent = document.title;
  for (const button of menuButtons) button.textContent = button.dataset.menu === 'file' ? (english ? 'File' : '文件') : (english ? 'View' : '视图');
  document.getElementById('open-project').textContent = english ? 'Open Book Folder' : '打开书籍文件夹';
  document.getElementById('local-library').textContent = english ? 'Return to Local Library' : '返回本机书架';
  if (!currentStatus?.message) document.getElementById('startup-message').textContent = english ? 'Opening your reading library…' : '正在打开阅读存档…';
}
showLanguage(navigator.language);
desktop?.getLanguage().then(({language}) => showLanguage(language)).catch(() => {});
function receive(status) {
  currentStatus = status;
  if (typeof status?.message === 'string' && status.message) document.getElementById('startup-message').textContent = status.message;
  document.getElementById('project-actions').hidden = status?.phase !== 'error';
}
desktop?.onLifecycleStatus(receive);
desktop?.getStartupStatus().then(receive).catch(() => {});
async function choose(action) {
  const buttons = [...document.querySelectorAll('#project-actions button')]; buttons.forEach(button => { button.disabled = true; });
  try { await action(); }
  catch { receive({phase: 'error', message: english ? 'Reading storage could not be opened. Choose a book folder again or return to your local library.' : '暂时无法打开阅读存档。可重新选择书籍文件夹，或返回本机书架。'}); }
  finally { buttons.forEach(button => { button.disabled = false; }); }
}
document.getElementById('open-project').addEventListener('click', () => void choose(async () => {
  const directory = await desktop?.chooseReadingProjectDirectory();
  if (directory) await desktop.openReadingProjectDirectory(directory);
}));
document.getElementById('local-library').addEventListener('click', () => void choose(() => desktop.useLocalLibrary()));
