import { t, locale } from './i18n.ts';
import {useEffect,useRef,useState} from 'react';
import type {BookView} from '../core/application-contract.ts';
import {bodyChapterCount} from '../core/book-versions.ts';
import {decodeBook} from '../core/books.ts';
import {Dialog} from './components.tsx';
import type {BookProjectLocations} from '../host/contract.ts';
import './book-directory.css';
import {sourceFileFromSelection, useDesktopWindowState} from './desktop-window.ts';
import {workbenchErrorLabel} from './copy.ts';

function bookActionErrorLabel(error: string): string {
  if (error.includes('请在前文导入全部完成后保存分享用工程副本')) return t('前文整理完成后可保存书籍副本。现在仍可导出完整阅读备份，保留当前整理进度。');
  if (error.includes('所选文件夹中没有可打开的书籍工程') || error.includes('请选择书籍工程文件夹')) return t('请选择先前保存的书籍文件夹。');
  if (error.includes('书籍工程文件格式无法识别') || error.includes('该工程的阅读资料不完整')) return t('这个文件夹里的阅读资料无法打开。请选择包含完整书籍资料的文件夹。');
  if (error.includes('工程副本未保存完成')) return t('书籍副本未保存成功。请选择有写入权限的文件夹，原阅读资料仍在。');
  if (error.includes('无法准备分享副本')) return t('暂时无法保存书籍副本。原阅读资料仍在。');
  return workbenchErrorLabel(error);
}

export function BookDetailsPanel({book,onRename,onExtend,onExtendFile,onRecognizeDirectory,onGetProjectLocations,onSaveProjectCopy,backgroundModelReady,onClose}:{book:BookView;onRename:(title:string)=>Promise<void>;onExtend:(raw:string,sourceFile?:import('../core/types.ts').BookSourceFile)=>Promise<void>;onExtendFile?:(file:File)=>Promise<void>;onRecognizeDirectory:(useModel:boolean)=>Promise<void>;onGetProjectLocations:()=>Promise<BookProjectLocations>;onSaveProjectCopy:(parentDirectory:string)=>Promise<{directory:string;title:string}>;backgroundModelReady?:boolean;onClose:()=>void}){
  const [title,setTitle]=useState(book.title),[saving,setSaving]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [recognizing,setRecognizing]=useState<'local'|'model'|undefined>();
  const [locations,setLocations]=useState<BookProjectLocations>();
  const { developerMode } = useDesktopWindowState();
  useEffect(()=>{let active=true;if(window.yixuDesktop)void onGetProjectLocations().then(value=>{if(active)setLocations(value);}).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:String(reason));});return()=>{active=false;};},[book.id]);
  const fileInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{setTitle(book.title);setError('');setNotice('');},[book.id,book.title]);
  const count=bodyChapterCount(book);
  async function save(action:()=>Promise<void>,success?:string){
    setSaving(true);setError('');setNotice('');
    try{await action();if(success)setNotice(success);}catch(reason){setError(reason instanceof Error?reason.message:String(reason));}finally{setSaving(false);}
  }
  async function recognize(useModel:boolean){
    setRecognizing(useModel?'model':'local');setError('');setNotice('');
    try{await onRecognizeDirectory(useModel);setNotice(t("目录已更新。可以从原来的位置继续阅读。"));}catch(reason){setError(reason instanceof Error?reason.message:String(reason));setNotice(t("原目录仍可使用。"));}finally{setRecognizing(undefined);}
  }
  async function openProject(){
    try{
      const desktop=window.yixuDesktop,selected=await desktop?.chooseReadingProjectDirectory?.(locations?.openedProjectDirectory);if(!selected||!desktop?.openReadingProjectDirectory)return;
      await save(async()=>{await desktop.openReadingProjectDirectory!(selected);},t("正在保存阅读记录并打开书籍文件夹…"));
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason));}
  }
  async function saveProjectCopy(){
    try{
      const selected=await window.yixuDesktop?.chooseProjectDirectory?.();if(!selected)return;
      await save(async()=>{const result=await onSaveProjectCopy(selected);setNotice(t("书籍副本已保存到 {0}。分享前请检查其中的交流记录。",result.directory));});
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason));}
  }
  const project=locations?.projects.find(project=>project.bookId===book.id);
  return <Dialog title={t("书籍信息")} onClose={onClose}><div className="book-details">
    <form onSubmit={event=>{event.preventDefault();if(!saving&&title.trim()&&title.trim()!==book.title)void save(()=>onRename(title.trim()),t("书名已保存。"));}}>
      <label className="form-field"><span>{t("书名")}</span><input aria-label={t("书名")} value={title} maxLength={200} disabled={saving} onChange={event=>setTitle(event.target.value)} /></label>
      <button className="btn btn-outline btn-small" disabled={saving||!title.trim()||title.trim()===book.title}>{t("保存书名")}</button>
    </form>
    <section className="book-source-details" aria-label={t("当前正文")}><h3>{t("当前正文")}</h3><p>{count?t("{0} 章",count.toLocaleString(locale())):t("{0} 个目录项",book.chapters.length.toLocaleString(locale()))} · {book.textLength.toLocaleString(locale())} {t("字")}</p></section>
    <section className="book-source-details" aria-label={t("书籍文件夹和原文")}><h3>{t("书籍文件夹")}</h3>
      {locations?.openedProjectDirectory?<p className="form-hint" style={{overflowWrap:'anywhere'}}>{t("正在使用的文件夹 {0}", locations.openedProjectDirectory)}</p>:<p>{t("当前使用本机书架。")}</p>}
      <div className="book-directory-actions"><button type="button" className="btn btn-outline btn-small" disabled={saving||!window.yixuDesktop?.chooseReadingProjectDirectory} onClick={()=>void openProject()}>{t("打开书籍文件夹")}</button><button type="button" className="btn btn-outline btn-small" disabled={saving||!window.yixuDesktop?.chooseProjectDirectory} onClick={()=>void saveProjectCopy()}>{t("保存书籍副本")}</button>{locations?.openedProjectDirectory&&window.yixuDesktop?.useLocalLibrary&&<button type="button" className="btn btn-outline btn-small" disabled={saving} onClick={()=>void save(async()=>{await window.yixuDesktop!.useLocalLibrary!();},t("正在保存当前阅读记录并返回本机书架…"))}>{t("返回本机书架")}</button>}</div>
      <p className="form-hint">{t("打开已有书籍文件夹，可以接着上次的位置读。保存书籍副本会复制这本书的原文、阅读位置、聊天和伙伴的理解。要备份整个阅读存档，请在「阅读记录」中选择「导出完整备份」。")}</p>
      {project&&<details><summary>{t("查看应用的资料位置")}</summary><p className="form-hint" style={{overflowWrap:'anywhere'}}>{project.directory}</p><p className="form-hint">{t("此处由应用管理。要把本书带到其他地方，请保存书籍副本。")}</p></details>}
      <h3>{t("原始 TXT 文件")}</h3>
      {book.sourceFile?<><p style={{overflowWrap:'anywhere'}}>{t("文件名：")}{book.sourceFile.name}</p>{book.sourceFile.path?<><p className="form-hint" style={{overflowWrap:'anywhere'}}>{t("导入时的位置：")}{book.sourceFile.path}</p>{window.yixuDesktop?.openSourceFileDirectory&&<button type="button" className="btn btn-outline btn-small" onClick={()=>void window.yixuDesktop!.openSourceFileDirectory!(book.sourceFile!.path!).catch(reason=>setError(String(reason)))}>{t("打开原文所在文件夹")}</button>}</>:<p className="form-hint">{t("这次只保存了文件名。用桌面客户端导入可记录文件位置。")}</p>}</>:<p className="form-hint">{t("当前没有可查看的原始文件信息。")}</p>}
      <p className="form-hint">{t("应用读取已保存的正文副本，原始 TXT 留在原处。新增章节请用「更新正文」。")}</p>
    </section>
    <section className="book-source-details" aria-label={t("目录识别")}><h3>{t("目录")}</h3>
      <p>{(book.directory?.entries.length??book.chapters.length).toLocaleString(locale())} {t("个目录项")}{book.directory?.unresolved?t(" · 有些标题待确认"):book.directory?t(" · 已识别"):t(" · 可重新识别部、卷和章")}</p>
      <div className="book-directory-actions"><button type="button" className="btn btn-outline btn-small" disabled={saving||!!recognizing} onClick={()=>void recognize(false)}>{recognizing==='local'?t("正在整理目录…"):t("在本机重新识别")}</button><button type="button" className="btn btn-outline btn-small" disabled={saving||!!recognizing||!backgroundModelReady} onClick={()=>void recognize(true)}>{recognizing==='model'?t("正在请模型识别…"):t("请模型帮忙识别")}</button></div>
      <p className="book-directory-model-note">{t("本机识别无需调用模型。请模型帮忙时，只会发送可能的标题和附近的排版信息，并计入后台服务用量。")}</p>
      {!backgroundModelReady&&<p className="book-directory-model-note">{t("请先在设置里连接后台服务，再使用模型识别。")}</p>}
      {recognizing&&<p className="book-directory-progress" role="status">{recognizing==='model'?t("正在请模型确认标题及所属的部或卷。你可以继续阅读。"):t("正在按原文标题和排版更新目录。你可以继续阅读。")}</p>}
    </section>
    <section className="book-source-details"><h3>{t("更新正文")}</h3><p>{t("请选择带有续章的完整 TXT，原有正文和章节顺序要与当前版本一致。更新后会保留阅读位置、交流和伙伴资料。")}</p>
      <button type="button" className="btn btn-outline btn-small" disabled={saving} onClick={()=>fileInput.current?.click()}>{t("选择 TXT 文件")}</button>
      <input ref={fileInput} type="file" accept=".txt,text/plain" aria-label={t("选择更新正文的 TXT 文件")} disabled={saving} hidden onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void save(()=>onExtendFile?onExtendFile(file):file.arrayBuffer().then(bytes=>onExtend(decodeBook(bytes),sourceFileFromSelection(file))),t("正文已更新，已有阅读记录已保留。"));}} />
    </section>
    {saving&&<p className="form-hint" role="status">{t("正在保存书籍信息…")}</p>}
    {notice&&<p className="form-hint" role="status">{notice}</p>}
    {error&&<><p className="callout amber" role="alert">{bookActionErrorLabel(error)}</p>{developerMode&&<details><summary>{t("开发诊断")}</summary><pre>{error}</pre></details>}</>}
  </div></Dialog>;
}
