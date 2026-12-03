import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { ApplicationMenuGroup, YixuDesktop } from './desktop-window.ts';
import { Icon } from './icons.tsx';
import { t } from './i18n.ts';
import appIcon from './theme-art/app-icon-32.png';

export type SettingsDestination = 'reading' | 'appearance' | 'language' | 'book' | 'about' | 'relationship' | 'chat-model' | 'model' | 'budget' | 'storage' | 'developer';
type MenuName = ApplicationMenuGroup | 'settings';
type MenuItem = { destination: SettingsDestination; label: string; disabled?: boolean };
interface MenuProps {
  desktop?: YixuDesktop;
  blocked: boolean;
  developerMode: boolean;
  hasBook: boolean;
  storageBusy?: boolean;
  demo: boolean;
  onSelect: (destination: SettingsDestination) => void;
  onLibrary: (button: HTMLButtonElement) => void;
  onVisibility: (open: boolean) => void;
  onError: (error: unknown) => void;
}

export function ApplicationMenu({ desktop, blocked, developerMode, hasBook, storageBusy, demo, onSelect, onLibrary, onVisibility, onError }: MenuProps) {
  const integrated = !!desktop?.integratedTitleBar;
  const [active, setActive] = useState<MenuName>();
  const controls = useRef<HTMLElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const groups: MenuItem[][] = [
    [{ destination: 'reading', label: t("阅读偏好") }, { destination: 'appearance', label: t("主题") },
      { destination: 'language', label: t("界面语言") },
      ...(hasBook ? [{ destination: 'book' as const, label: t("书籍信息") }] : [])],
    [{ destination: 'about', label: t("伙伴资料") }, { destination: 'relationship', label: t("相处方式") },
      { destination: 'chat-model', label: t("聊天模型") }],
    [{ destination: 'model', label: t("整理书籍的模型") }, { destination: 'budget', label: t("用量上限") },
      ...(desktop?.chooseReadingStorageLocation ? [{ destination: 'storage' as const, label: t("阅读存档位置"), disabled: storageBusy }] : [])],
  ];
  if (developerMode) groups.push([{ destination: 'developer', label: t("开发者选项") }]);

  useEffect(() => { onVisibility(!!active); }, [active, onVisibility]);
  useEffect(() => { if (blocked) setActive(undefined); }, [blocked]);
  useEffect(() => desktop?.onApplicationSettingsRequested?.(() => {
    if (!blocked) setActive('settings');
  }), [desktop, blocked]);
  useLayoutEffect(() => {
    if (active === 'settings') list.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
  }, [active]);
  useEffect(() => {
    if (active !== 'settings') return;
    const outside = (event: Event) => {
      if (!controls.current?.contains(event.target as Node)) setActive(undefined);
    };
    const dismiss = () => setActive(undefined);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('blur', dismiss);
    };
  }, [active]);
  useEffect(() => {
    if (!integrated || blocked) return;
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const name = event.key.toLowerCase();
      if (name === 'f10' && !event.altKey) {
        event.preventDefault();
        controls.current?.querySelector<HTMLButtonElement>('[data-menu="file"]')?.focus();
      } else if (event.altKey && ['f', 'v', 's'].includes(name)) {
        event.preventDefault();
        const menu = name === 'f' ? 'file' : name === 'v' ? 'view' : 'settings';
        controls.current?.querySelector<HTMLButtonElement>(`[data-menu="${menu}"]`)?.click();
      }
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, [integrated, blocked]);

  async function openNative(group: ApplicationMenuGroup, trigger: HTMLButtonElement) {
    const bounds = trigger.getBoundingClientRect();
    trigger.focus();
    setActive(group);
    try { await desktop?.popupApplicationMenu?.(group, bounds.left, bounds.bottom); }
    catch (error) { onError(error); }
    finally { setActive(current => current === group ? undefined : current); }
  }
  function navigate(event: KeyboardEvent<HTMLElement>) {
    const trigger = event.target instanceof HTMLElement && event.target.closest<HTMLButtonElement>('[data-menu]');
    if (trigger && event.key === 'ArrowDown') {
      event.preventDefault();
      if (active !== 'settings' || trigger !== settingsButton.current) trigger.click();
      else list.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
      return;
    }
    if (integrated && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const buttons = Array.from(controls.current?.querySelectorAll<HTMLButtonElement>('[data-menu]') ?? []);
      const index = buttons.indexOf(trigger || settingsButton.current!);
      event.preventDefault();
      setActive(undefined);
      buttons[(index + buttons.length + (event.key === 'ArrowRight' ? 1 : -1)) % buttons.length]?.focus();
      return;
    }
    if (active !== 'settings') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setActive(undefined);
      settingsButton.current?.focus();
    } else if (['Home', 'End', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      const items = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []);
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + items.length + (event.key === 'ArrowUp' ? -1 : 1)) % items.length;
      event.preventDefault();
      items[next]?.focus();
    }
  }
  const menus = <nav className="application-menus" aria-label={t("应用菜单")} ref={controls} onKeyDown={navigate}>
    {integrated && (['file', 'view'] as const).map(group =>
      <button key={group} type="button" data-menu={group} disabled={blocked} aria-haspopup="menu" aria-expanded={active === group}
        onClick={event => void openNative(group, event.currentTarget)}>{group === 'file' ? t("文件") : t("视图")}</button>)}
    <div className="settings-menu-anchor">
      <button type="button" data-menu="settings" ref={settingsButton} disabled={blocked}
        className={integrated ? undefined : 'btn btn-small'} aria-label={integrated ? t("设置") : t("打开设置")}
        aria-controls={active === 'settings' ? menuId : undefined} aria-haspopup="menu" aria-expanded={active === 'settings'}
        onClick={() => setActive(current => current === 'settings' ? undefined : 'settings')}>
        {!integrated && <Icon name="settings" size={17} />}<span>{t("设置")}</span>
      </button>
      {active === 'settings' && !blocked && <div ref={list} className="settings-menu" role="menu" aria-label={t("设置")} id={menuId}>
        {groups.map(group => <div role="group" key={group[0].destination}>{group.map(item =>
          <button type="button" role="menuitem" key={item.destination} disabled={item.disabled} tabIndex={-1}
            onClick={() => { settingsButton.current?.focus(); setActive(undefined); onSelect(item.destination); }}>{item.label}</button>)}</div>)}
      </div>}
    </div>
  </nav>;
  if (!integrated) return menus;
  return <header className="desktop-titlebar">
    <div className="desktop-titlebar-content">
      <button className="desktop-brand" type="button" aria-label={t("打开书架与目录")} title={t("书架与目录")}
        disabled={blocked} onClick={event => onLibrary(event.currentTarget)}>
        <span className="desktop-brand-mark"><img src={appIcon} width={18} height={18} alt="" /></span>
        <span>{t("宜序伴读")}</span>
      </button>
      {menus}
      {demo && <small>{t("界面演示")}</small>}
    </div>
  </header>;
}
