import { t } from './i18n.ts';
import { workbenchErrorLabel } from './copy.ts';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from './icons.tsx';

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    container.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (Array.from(document.querySelectorAll('[role="dialog"]')).at(-1) !== container.current) return;
      if (event.key === 'Escape') { event.preventDefault(); close.current(); }
      if (event.key === 'Tab') {
        const controls = Array.from(container.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),summary,[tabindex="0"]') ?? []);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <><div className="panel-backdrop" onClick={onClose} /><div className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={container}><div className="modal-header"><h2>{title}</h2><button type="button" className="icon-btn" onClick={onClose} aria-label={t("关闭")}><Icon name="close" /></button></div><div className="modal-content">{children}</div></div></>;
}

export function Drawer({ title, subtitle, children, footer, tabs, onClose }: { title: string; subtitle?: string; children: ReactNode; footer?: ReactNode; tabs?: ReactNode; onClose: () => void }) {
  const container = useRef<HTMLElement>(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    container.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (Array.from(document.querySelectorAll('[role="dialog"]')).at(-1) !== container.current) return;
      if (event.key === 'Escape') { event.preventDefault(); close.current(); }
      if (event.key === 'Tab') {
        const controls = Array.from(container.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),summary,[tabindex="0"]') ?? []);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <><div className="panel-backdrop" onClick={onClose} /><section className="drawer" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={container}><header className="drawer-header"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="icon-btn" aria-label={t("关闭")} onClick={onClose}><Icon name="close" /></button></header>{tabs}<div className="drawer-content">{children}</div>{footer && <footer className="drawer-footer">{footer}</footer>}</section></>;
}

export function ImportDialog({ onClose, onFile, onText }: { onClose: () => void; onFile: (file: File) => Promise<void>; onText: (title: string, text: string) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [title, setTitle] = useState(''), [text, setText] = useState('');
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); onClose(); } catch (error) { setError(error instanceof Error ? error.message : t("导入失败，请检查文件后重试。")); } finally { setBusy(false); }
  }
  return <Dialog title={t("添加书籍或恢复备份")} onClose={onClose}>
    <div className={`import-drop${dragging ? ' dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file && !busy) void run(() => onFile(file)); }}>
      <Icon name="book" size={31} /><h3>{busy ? t("正在导入文件…") : t("拖入文件")}</h3><p>{t("可选择 TXT 书籍或宜序伴读备份文件。")}</p><button className="btn btn-primary" disabled={busy} onClick={() => input.current?.click()}><Icon name="plus" size={16} />{t("选择文件")}</button>
      <input ref={input} type="file" accept=".txt,.json,text/plain,application/json" hidden onChange={event => { const file = event.target.files?.[0]; if (file) void run(() => onFile(file)); event.target.value = ''; }} />
    </div>
    {error && <p className="callout amber" role="alert">{workbenchErrorLabel(error)}</p>}
    <details className="import-alternative"><summary>{t("也可以粘贴一段原文")}</summary><label className="form-field"><span>{t("书名")}</span><input value={title} onChange={event => setTitle(event.target.value)} placeholder={t("为这份原文起一个名字")} maxLength={100} /></label><label className="form-field"><span>{t("原文内容")}</span><textarea rows={6} value={text} onChange={event => setText(event.target.value)} placeholder={t("粘贴你有权阅读和使用的原文")} /></label><button className="btn btn-primary" disabled={busy || !title.trim() || !text.trim()} onClick={() => void run(() => onText(title.trim(), text))}>{t("添加原文")}<Icon name="arrow" size={15} /></button></details>
    <p className="inline-note" style={{ marginTop: 17 }}>{t("TXT 会加入当前书架。备份会恢复为一份新的阅读存档，已有存档会保留。")}</p>
  </Dialog>;
}

export function Notice({ text, error, onClose }: { text: string; error?: boolean; onClose: () => void }) {
  return <div className={`notification${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}><span>{text}</span><button className="icon-btn" onClick={onClose} aria-label={t("收起提示")}><Icon name="close" size={15} /></button></div>;
}

export function EmptyReader({ onImport, onChooseStorage, storageBusy }: {
  onImport: () => void;
  onChooseStorage?: () => void;
  storageBusy?: boolean;
}) {
  return <div className="reader-empty reader-welcome">
    <div className="welcome-inner">
      <Icon name="book" size={38}/>
      <h2>{t("开始阅读")}</h2>
      <button type="button" className="welcome-action welcome-primary" aria-labelledby="welcome-add" aria-describedby="welcome-add-help" onClick={onImport}>
        <span className="welcome-icon"><Icon name="plus" size={21}/></span>
        <span><strong id="welcome-add">{t("添加书籍")}</strong><small id="welcome-add-help">{t("选择 TXT 文件，加入书架。")}</small></span>
        <Icon name="chevron" size={15}/>
      </button>
      {onChooseStorage && <button type="button" className="welcome-action" aria-labelledby="welcome-location" aria-describedby="welcome-location-help" disabled={storageBusy} onClick={onChooseStorage}>
        <span className="welcome-icon"><Icon name="folder" size={21}/></span>
        <span><strong id="welcome-location">{t("指定阅读存档位置")}</strong><small id="welcome-location-help">{t("选择保存阅读进度和聊天记录的文件夹。")}</small></span>
        <Icon name="chevron" size={15}/>
      </button>}
    </div>
  </div>;
}
