import { modelEffortLabel, t, locale, setInterfaceLanguage, systemLanguage, useInterfaceLanguage } from './i18n.ts';
import {MarkdownMessage} from './MarkdownMessage.tsx';
import {BookDirectory} from './BookDirectory.tsx';
import {conversationBelongsToPartner} from '../core/discussion-recall.ts';
import {usageTokens} from '../core/accounting.ts';
import {workbenchAutomationAttributes,workbenchSourceIdentity,sameWorkbenchSource} from './events.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { WorkbenchClient, WorkbenchSnapshot, WorkbenchExportFile,WorkbenchSourceIdentity } from './contract.ts';
import type {ReadingRecoveryCapability} from '../core/types.ts';
import { decodeBook } from '../core/books.ts';
import { Dialog, Drawer, EmptyReader, ImportDialog, Notice } from './components.tsx';
import { Icon } from './icons.tsx';
import { ApplicationMenu, type SettingsDestination } from './ApplicationMenu.tsx';
import { AppearanceSettings } from './AppearanceSettings.tsx';
import { applyWorkbenchTheme, useAppearance, type Appearance } from './appearance.ts';
import appIcon from './theme-art/app-icon-32.png';
import { SettingsPanel, type SettingsSection } from './SettingsPanel.tsx';
import type { SettingsDraft } from './SettingsPanel.tsx';
import { PartnerPanel, type PartnerSection } from './PartnerPanel.tsx';
import { PartnerAvatar, PartnerMessageAuthor } from './PartnerAvatar.tsx';
import { ReadingRangePanel, bulkPreparationNoticePhase, bulkPreparationAttentionKey } from './ReadingRangePanel.tsx';
import { restoreReadingPosition, visibleReadingRange,readingPositionOffset } from './visible-reading.ts';
import { readingParagraphs } from './reading-layout.ts';
import { UnderstandingPanel } from './UnderstandingPanel.tsx';
import { ParagraphNotesPanel, useParagraphNotes } from './ParagraphNotes.tsx';
import { ReadingStatusControls } from './ReadingStatusControls.tsx';
import type { PublishedReplyTarget } from './PublishedReplyPreview.tsx';
import { PublishedReplyPreview } from './PublishedReplyPreview.tsx';
import { EmojiPicker, MessageEmojiReactions, isEmojiOnlyText } from './EmojiInteraction.tsx';
import { ActivityPanel } from './ActivityPanel.tsx';
import { ProcessEvents } from './ProcessEvents.tsx';
import type { ParagraphDraft } from './ParagraphNotes.tsx';
import { messageDraftKey, paragraphDraftKey, useWorkbenchDrafts } from './drafts.ts';
import { workbenchErrorLabel as readableError, readingStatusLabel, recoveryReasonLabel } from './copy.ts';
import {AutoReadingControls} from './AutoReadingControls.tsx';
import {BookDetailsPanel} from './BookDetailsPanel.tsx';
import {useReadingViewport} from './use-reading-viewport.ts';
import {useAutoReading} from './use-auto-reading.ts';
import type {AutoReadingSettings} from './contract.ts';
import {availableRecovery,recoveryActionLabel,performRecovery,shouldShowCurrentRecovery} from './activity-presentation.ts';
import {ReplyVisibility} from './ReplyVisibility.tsx';
import {ChatReplyBody} from './ChatReplyBody.tsx';
import {MessageActions} from './MessageActions.tsx';
import {ReplyProgress} from './ReplyProgress.tsx';
import {projectReplyProgress} from './reply-progress.ts';
import type {ChatSummary} from '../core/ui-records.ts';
import {bookVersionAllowsRange} from '../core/book-versions.ts';
import {useChatViewport} from './use-chat-viewport.ts';
import {useConversationMessages} from './use-conversation-messages.ts';
import {useDesktopWindowState,nativeReadingVisible,manualReadingVisible,sourceFileFromSelection} from './desktop-window.ts';

const navigationDrawerQuery = '(max-width:900px)';
const number = (value: number) => Intl.NumberFormat(locale()).format(value);
const time = (value: number) => new Date(value).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
type DetailTab = 'understanding' | 'process' | 'budget' | 'sessions';
type StreamingReply=NonNullable<WorkbenchSnapshot['streamingReplies']>[number];
async function downloadJSON(load:()=>Promise<WorkbenchExportFile>){
  type Writable={write(value:Uint8Array|string):Promise<void>;close():Promise<void>;abort():Promise<void>};
  const picker=(window as unknown as {showSaveFilePicker?:(options:unknown)=>Promise<{createWritable():Promise<Writable>}>}).showSaveFilePicker;
  // Open the native chooser in the original user gesture, before export preparation awaits.
  let target:{createWritable():Promise<Writable>}|undefined;
  if(picker)try{target=await picker.call(window,{get suggestedName(){return t("伴读记录.json");},types:[{get description(){return t("伴读 JSON");},accept:{'application/json':['.json']}}]});}catch(error){if((error as Error).name==='AbortError')return false;throw error;}
  const result=await load();let response:Response|undefined;
  if('download'in result){
    if(!result.download.url||!result.download.token)throw Error(t("导出文件暂未就绪，请重新导出。"));
    response=await fetch(result.download.url,{headers:{Authorization:'Bearer '+result.download.token}});
    if(!response.ok||response.headers.get('X-Content-SHA256')!==result.download.sha256)throw Error(t("下载的文件与本次导出不符。请重新导出，原存档仍在。"));
  }
  if(target){const file=await target.createWritable();try{
    if(response){if(!response.body)throw Error(t("暂时无法读取导出文件，请重新导出。"));const reader=response.body.getReader();let bytes=0;for(;;){const next=await reader.read();if(next.done)break;bytes+=next.value.length;await file.write(next.value);}if('download'in result&&bytes!==result.download.bytes)throw Error(t("下载的文件不完整，请重新导出。"));}
    else if('text'in result)await file.write(result.text);
    await file.close();
  }catch(error){await file.abort();throw error;}return 'saved' as const;}
  const blob=response?await response.blob():new Blob(['text'in result?result.text:''],{type:'application/json;charset=utf-8'});
  const url=URL.createObjectURL(blob),anchor=document.createElement('a');anchor.href=url;anchor.download=result.name;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),10000);return 'requested' as const;
}

export function Workbench({ client, initialAppearance }: { client: WorkbenchClient; initialAppearance?: Appearance }) {
  const language=useInterfaceLanguage();
  const desktop = window.yixuDesktop;
  const appearance = useAppearance(desktop, initialAppearance);
  const theme = appearance.value.theme;
  useLayoutEffect(() => applyWorkbenchTheme(theme), [theme]);
  const desktopWindow=useDesktopWindowState(),manualWindowVisible=nativeReadingVisible(desktopWindow),developerMode=desktopWindow.developerMode;
  const snapshot = useSyncExternalStore(listener => client.subscribe(listener), () => client.getSnapshot());
  const { app, book, page } = snapshot;
  const bulkBlocked=!!snapshot.bulkPreparation?.blocked;
  const initializingLanguage=useRef<string|undefined>(undefined);
  useEffect(()=>{
    const saved=app.state.settings.language;
    const next=saved??systemLanguage();
    setInterfaceLanguage(next);
    void window.yixuDesktop?.setLanguage?.(next).catch(()=>{});
    if(!saved&&initializingLanguage.current!==snapshot.sessionId){
      initializingLanguage.current=snapshot.sessionId;
      void client.setLanguage(next,true).catch(error=>console.error('Save interface language:',error));
    }
  },[client,snapshot.sessionId,app.state.settings.language]);
  const retainedPage=useRef<{archiveId:string;page:NonNullable<WorkbenchSnapshot['page']>}|undefined>(undefined);
  if(page)retainedPage.current={archiveId:snapshot.sessionId,page};
  const previousPage=retainedPage.current;
  const readerPage=page??(previousPage?.archiveId===snapshot.sessionId&&previousPage.page.bookId===book?.id&&previousPage.page.version===book?.version?previousPage.page:undefined);
  const readerParagraphs=useMemo(()=>readerPage?readingParagraphs(readerPage.text,readerPage.start,readerPage.chapterTitle,{partialStart:readerPage.partialStart,partialEnd:readerPage.partialEnd}):[],[readerPage?.text,readerPage?.start,readerPage?.chapterTitle,readerPage?.partialStart,readerPage?.partialEnd]);
  const [importOpen, setImportOpen] = useState(false), [settingsSection, setSettingsSection] = useState<SettingsSection>(), [detail, setDetail] = useState<DetailTab | undefined>();
  const [mobileTab, setMobileTab] = useState<'reading' | 'chat'>('reading');
  const [navOpen, setNavOpen] = useState(false);
  const [shelfPreference, setShelfPreference] = useState<boolean>();
  const shelfExpanded = shelfPreference ?? !book;
  const [progressOpen, setProgressOpen] = useState(false);
  const sidebar = useRef<HTMLElement>(null);
  const navTrigger = useRef<HTMLElement | null>(null);
  const importReturnTarget = useRef<HTMLElement | null>(null);
  const [partnerSection, setPartnerSection] = useState<PartnerSection>(), [rangeOpen, setRangeOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  const settingsOpen = !!settingsSection, partnerOpen = !!partnerSection;
  const [rangeModalOpen,setRangeModalOpen]=useState(false);
  const seenBulkNotices=useRef(new Set<string>());
  const bulkNoticePhase=bulkPreparationNoticePhase(snapshot.bulkPreparation,!!snapshot.connectionError),bulkNoticeJobId=snapshot.bulkPreparation?.jobId,bulkAttentionKey=bulkPreparationAttentionKey(snapshot.bulkPreparation,!!snapshot.connectionError);
  useEffect(()=>{
    if(!bulkNoticeJobId||!bulkNoticePhase)return;
    const acknowledgement=snapshot.bulkNoticeAcknowledgements?.[bulkNoticeJobId];
    if(bulkNoticePhase==='attention'?acknowledgement?.attention===bulkAttentionKey:acknowledgement?.[bulkNoticePhase])return;
    const key=JSON.stringify([snapshot.sessionId,bulkNoticeJobId,bulkNoticePhase,bulkAttentionKey]);if(seenBulkNotices.current.has(key))return;
    seenBulkNotices.current.add(key);setRangeOpen(true);
  },[snapshot.sessionId,bulkNoticeJobId,bulkNoticePhase,bulkAttentionKey,snapshot.bulkNoticeAcknowledgements]);
  const [renameOpen, setRenameOpen] = useState(false), [conversationName, setConversationName] = useState('');
  const [bookDetailsOpen, setBookDetailsOpen] = useState(false);
  const [emojiOpen,setEmojiOpen]=useState(false),emojiTrigger=useRef<HTMLButtonElement>(null);
  const [focusedPublication,setFocusedPublication]=useState<string>();
  const [unreadReplies,setUnreadReplies]=useState<readonly PublishedReplyTarget[]>([]);
  const [paragraphPublication,setParagraphPublication]=useState<PublishedReplyTarget>();
  const [endingRequested,setEndingRequested]=useState(false);
  const [pauseRequested,setPauseRequested]=useState(false);
  const pauseRef=useRef(false);
  const endingRef=useRef(false);
  const [chapterSearch, setChapterSearch] = useState(''), [fontSize, setFontSize] = useState(19);
  const [historyConversation, setHistoryConversation] = useState('');
  const [localNotice, setLocalNotice] = useState(''), [localError, setLocalError] = useState(''), [positionOpen, setPositionOpen] = useState(false), [positionDraft, setPositionDraft] = useState('');
  const sourceProducer=useRef({id:crypto.randomUUID(),sequence:0});
  const [sourceRegistration,setSourceRegistration]=useState<{archiveId:string;connectionEpoch:string;epoch:string}>();
  const sourceRegistrationRef=useRef<typeof sourceRegistration>(undefined);
  const [noteParagraph, setNoteParagraph] = useState<number>();
  const [automaticHere,setAutomaticHere]=useState(false);
  const sendingDrafts = useRef(new Set<string>());
  const [sendingMessageKeys,setSendingMessageKeys]=useState<ReadonlySet<string>>(()=>new Set());
  const composer = useRef<HTMLTextAreaElement>(null), sourcePaper = useRef<HTMLDivElement>(null), sourceContent = useRef<HTMLDivElement>(null);
  const scrollAnchor=useRef<{bookId:string;version:string;navigationRevision:number;position:number;offset:number}|undefined>(undefined);
  const [mobileLayout,setMobileLayout]=useState(()=>matchMedia('(max-width:760px)').matches);
  useEffect(()=>{const media=matchMedia('(max-width:760px)'),change=()=>setMobileLayout(media.matches);media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
  const partner = app.state.partners.find(item => item.id === app.state.partnerId);
  const conversations = app.state.conversations.filter(item => item.bookId === book?.id && conversationBelongsToPartner(app.state,item)).slice().sort((a, b) => b.createdAt - a.createdAt);
  const conversationContinuity=app.conversationContinuity?.find(item=>item.bookId===book?.id&&item.partnerId===app.state.partnerId);
  const activeConversation = conversations.some(item=>item.id===conversationContinuity?.conversationId)?conversationContinuity!.conversationId:app.session?.bookId === book?.id && conversations.some(item=>item.id===app.session?.id) ? app.session?.id : conversations[0]?.id;
  const displayedConversation = conversations.some(item => item.id === historyConversation) ? historyConversation : activeConversation;
  const displayedConversationRecord=conversations.find(item=>item.id===displayedConversation);
  const previousConversation=conversations.find(item=>item.id===(displayedConversationRecord?.previousConversationId??(displayedConversation===activeConversation?conversationContinuity?.previousConversationId:undefined)));
  const drafts = useWorkbenchDrafts(client, snapshot, setLocalError);
  useEffect(() => window.yixuDesktop?.onBeforeReadingStorageChange?.(() => drafts.flushCurrentArchive()), [drafts]);
  const messageKey = book ? messageDraftKey(book.id, book.version, displayedConversation) : '';
  const message = book ? drafts.read(snapshot.sessionId, messageKey, snapshot.drafts?.[messageKey]).text : '';
  const setMessage = (text: string) => { if (book) drafts.set(snapshot.sessionId, messageKey, { text }); };
  const busy = app.busy || snapshot.busyAction;
  const paused = pauseRequested||app.readingControl?.state === 'paused', stopping = endingRequested||app.readingControl?.state === 'stopping';
  const activeSession = app.session?.bookId === book?.id && app.session?.active ? app.session : undefined;
  const readingSession = app.session?.bookId === book?.id && app.session?.active && app.session.mode === 'reading' ? app.session : undefined;
  const quiet = snapshot.readingQuiet ?? app.session?.quiet ?? app.state.settings.defaultQuiet;
  const partnerThinking=app.activities.some(item=>item.bookId===book?.id&&item.partnerId===app.state.partnerId&&item.kind!=='maintenance'&&['preparing','waiting-model','tools'].includes(item.stage));
  const shownError=localError;
  const length = book?.textLength ?? 0;
  const browsePercent = length ? Math.max(0, Math.min(100, ((page?.position ?? book?.position ?? 0) / length) * 100)) : 0;
  const libraryBooks = app.state.books.filter(item => !item.archived);
  const availableSources = snapshot.sources.filter(source => !source.historical);
  const locationBusy = desktopWindow.switching;
  const chooseStorage = desktop?.chooseReadingStorageLocation
    ? () => void run(() => desktop.chooseReadingStorageLocation!())
    : undefined;
  const knownChars = book?.known.reduce((total, range) => total + range.end - range.start, 0) ?? 0;
  const selectedChapter = page?.chapterIndex ?? 0;
  const positionChapter = book?.chapters.slice().reverse().find(chapter => chapter.start <= Number(positionDraft) - 1)?.index ?? selectedChapter;
  const paragraphs = page?readerParagraphs:[];
  // Core revision also covers forgotten dependencies and excluded source chats.
  const notesRevision = String(app.revision);
  const paragraphNotes = useParagraphNotes(client, book?.id, page, notesRevision,book,{archiveId:snapshot.sessionId,partnerId:app.state.partnerId});
  const linkedAnchor=paragraphPublication&&paragraphPublication.bookId===book?.id?paragraphPublication.anchor:undefined;
  const linkedNotes=useParagraphNotes(client,book?.id,linkedAnchor,notesRevision,book,{archiveId:snapshot.sessionId,partnerId:app.state.partnerId});
  const selectedParagraph = paragraphs.find(paragraph => paragraph.start === noteParagraph)??(linkedAnchor?{start:linkedAnchor.start,end:linkedAnchor.end,text:linkedAnchor.quote,version:linkedAnchor.version}:undefined);
  const selectedNotes=linkedAnchor?linkedNotes:paragraphNotes;
  const noteOrigin = useRef<HTMLElement | null>(null);
  const focusNotePanel = useRef(false);
  const closeNotes = () => {
    setNoteParagraph(undefined);
    setParagraphPublication(undefined);
    if (noteOrigin.current?.isConnected) noteOrigin.current.focus({preventScroll: true});
    noteOrigin.current = null;
  };
  const openParagraph = (start: number, trigger?: HTMLElement, fromKeyboard = false) => {
    if (paragraphs.find(paragraph => paragraph.start === start)?.fragment) return;
    noteOrigin.current = trigger ?? null;
    focusNotePanel.current = fromKeyboard;
    setParagraphPublication(undefined);
    setNoteParagraph(start);
  };
  useLayoutEffect(() => {
    if (selectedParagraph && focusNotePanel.current) {
      focusNotePanel.current = false;
      document.querySelector<HTMLButtonElement>('.inline-note-panel .note-return')?.focus({preventScroll: true});
    }
  }, [noteParagraph, selectedParagraph?.start]);
  const notesFor = (paragraph: { start: number; end: number }) => paragraphNotes.items.filter(comment => comment.anchor.start < paragraph.end && comment.anchor.end > paragraph.start);
  const selectedNoteKey = book && selectedParagraph ? paragraphDraftKey(book.id, ('version' in selectedParagraph?selectedParagraph.version:undefined)??book.version, selectedParagraph.start, selectedParagraph.end) : '';
  const noteDraftProps = {
    draft: drafts.read(snapshot.sessionId, selectedNoteKey, snapshot.drafts?.[selectedNoteKey]),
    onDraftChange: (draft: ParagraphDraft) => { if (selectedNoteKey) drafts.set(snapshot.sessionId, selectedNoteKey, draft); },
    onPublished: (submitted: ParagraphDraft) => drafts.clearSubmitted(snapshot.sessionId, selectedNoteKey, submitted),
    onDetails: () => setDetail('process'),
  };
  const panelOpen = preferencesOpen || appearanceOpen || importOpen || settingsOpen || !!detail || positionOpen || partnerOpen || rangeModalOpen || renameOpen || bookDetailsOpen || !!selectedParagraph && mobileLayout || navOpen && matchMedia(navigationDrawerQuery).matches;
  const overlayOpen = panelOpen || menuVisible;
  const chatVisible=manualWindowVisible&&snapshot.sourceOwner?.producerId===sourceProducer.current.id&&!overlayOpen&&!selectedParagraph&&(!mobileLayout||mobileTab==='chat');
  const conversationMessages=useConversationMessages(client,snapshot,displayedConversation,focusedPublication,chatVisible),chats=conversationMessages.messages;
  const chatScope=JSON.stringify([snapshot.sessionId,book?.id,app.state.partnerId,displayedConversation]);
  const chatViewport=useChatViewport(chatScope,chats.map(chat=>chat.id),chatVisible,{available:conversationMessages.hasEarlier,loading:conversationMessages.loading,error:conversationMessages.error,load:conversationMessages.loadEarlier,retain:conversationMessages.retain,retained:conversationMessages.retained,resume:()=>returnToLatest()});
  const answered=new Set(chats.filter(chat=>chat.role==='assistant').map(chat=>chat.replyTo));
  const conversationStreams=snapshot.streamingReplies?.filter(reply=>reply.bookId===book?.id&&reply.conversationId===displayedConversation&&!reply.paragraphCommentId&&!answered.has(reply.questionId))??[];
  const latestQuestion=chats.filter(chat=>chat.role==='user').at(-1);
  const initialDisplay=useRef({scope:'',through:-1});
  if(initialDisplay.current.scope!==chatScope)initialDisplay.current={scope:chatScope,through:chats.at(-1)?.displayOrder??-1};
  const entries:{key:string;chat?:typeof chats[number];stream?:StreamingReply}[]=chats.map(chat=>({key:chat.role==='assistant'&&chat.replyTo?'answer:'+chat.replyTo:chat.id,chat}));
  const answerCounts=new Map<string,number>();
  for(const {key} of entries)answerCounts.set(key,(answerCounts.get(key)??0)+1);
  for(const entry of entries)if(answerCounts.get(entry.key)!>1)entry.key=entry.chat!.id;
  if(!conversationMessages.detached)entries.push(...conversationStreams.map(stream=>({key:'answer:'+stream.questionId,stream})));
  function returnToLatest(){setFocusedPublication(undefined);conversationMessages.showLatest();chatViewport.latest();}

  async function run(action: () => Promise<unknown>, success?: string) {
    setLocalError('');
    try { await action(); if (success) setLocalNotice(success); }
    catch (error) { setLocalError(error instanceof Error ? error.message : t("操作暂时未完成，请查看处理详情。")); }
  }
  async function captureSource(source:WorkbenchSourceIdentity,visible:boolean,range?:{start:number;end:number},startFollowing=false,automatic=false){
    if(!automatic&&!manualReadingVisible()){visible=false;range=undefined;}
    if(visible&&range){const offset=readingPositionOffset(sourcePaper.current,sourceContent.current,range.start);if(offset!==undefined)scrollAnchor.current={bookId:source.bookId,version:source.version,navigationRevision:source.navigationRevision,position:range.start,offset};}
    let registration=sourceRegistrationRef.current;
    if(startFollowing&&registration){
      const epoch=await client.activateReadingSource(sourceProducer.current.id,registration.epoch);
      if(!epoch)throw Error(t("暂时无法开始伴读，请稍后再试。"));
      registration={...registration,epoch};sourceRegistrationRef.current=registration;setSourceRegistration(registration);
    }
    if(!registration||registration.archiveId!==source.archiveId||registration.connectionEpoch!==snapshot.sourceConnectionEpoch)throw Error(t("暂时无法确认你正在看的段落。请等正文显示后再开始伴读。"));
    const receipt=await client.captureReadingSource({source,producerId:sourceProducer.current.id,sourceEpoch:registration.epoch,sequence:++sourceProducer.current.sequence,visible,readingMode:automatic?'developer-auto':'manual',...(range?{range}:{}),...(startFollowing?{startFollowing:true}:{})});
    return receipt;
  }
  async function startAutomatic(settings:AutoReadingSettings){
    if(!snapshot.modelReady&&snapshot.mode==='live'){setDetail(undefined);setSettingsSection(undefined);setPartnerSection('model');return;}
    if(snapshot.backgroundModelReady===false){setDetail(undefined);setSettingsSection('model');return;}
    const source=workbenchSourceIdentity(snapshot),registration=sourceRegistration,range=visibleReadingRange(sourcePaper.current,sourceContent.current,page);
    if(!source||!registration||!range)throw Error(t("请等正文载入后再开始伴读。"));
    await client.startAutoReading({source,producerId:sourceProducer.current.id,sourceEpoch:registration.epoch,sequence:++sourceProducer.current.sequence,visible:true,range,readingMode:'developer-auto'},settings);
    const owner=client.getSnapshot().sourceOwner;if(owner?.producerId===sourceProducer.current.id){const next={...registration,epoch:owner.epoch};sourceRegistrationRef.current=next;setSourceRegistration(next);}
    setAutomaticHere(client.getSnapshot().autoReading?.phase==='reading');
  }
  const startAutomaticRef=useRef(startAutomatic);
  useLayoutEffect(()=>{startAutomaticRef.current=startAutomatic;});
  useEffect(()=>{
    const desktop=window.yixuDesktop;
    if(!desktop?.onAutoReadingRequested||!desktop.respondAutoReading)return;
    return desktop.onAutoReadingRequested(request=>{
      void(async()=>{
        let result:{ok:boolean;error?:string};
        try{
          await startAutomaticRef.current(request.settings);
          if(client.getSnapshot().autoReading?.phase!=='reading')throw Error(t("自动伴读尚未开始。请检查模型设置，并确认阅读区能显示正文。"));
          result={ok:true};
        }catch(error){result={ok:false,error:error instanceof Error?error.message:t("自动阅读启动未完成")};}
        await desktop.respondAutoReading!(request.id,result);
      })().catch(error=>setLocalError(error instanceof Error?error.message:t("尚未确认自动伴读是否开始，请查看自动伴读状态。")));
    });
  },[client]);
  useEffect(()=>{if(snapshot.autoReading?.phase!=='reading')setAutomaticHere(false);},[snapshot.autoReading?.phase]);
  useAutoReading(client,snapshot,sourcePaper,sourceContent,automaticHere,async()=>{
    const source=workbenchSourceIdentity(snapshot),range=visibleReadingRange(sourcePaper.current,sourceContent.current,page);
    if(!source||!range)throw Error(t("当前正文不可见"));return captureSource(source,true,range,false,true);
  });
  function openNavigation(target: 'books' | 'directory', trigger: HTMLElement) {
    setMobileTab('reading');
    if (target === 'books') setShelfPreference(true);
    const inDrawer = matchMedia(navigationDrawerQuery).matches;
    if (inDrawer && navOpen) {
      closeNavigation();
      return;
    }
    navTrigger.current = trigger;
    setNavOpen(inDrawer);
    requestAnimationFrame(() => {
      const nav = sidebar.current;
      const directoryControl = target === 'directory' && (nav?.querySelector<HTMLElement>('.chapter-item[aria-current="location"]') ?? nav?.querySelector<HTMLElement>('.chapter-search input'));
      (directoryControl || nav?.querySelector<HTMLElement>('.shelf-toggle'))?.focus({preventScroll: true});
    });
  }
  function closeNavigation() {
    setNavOpen(false);
    if (matchMedia(navigationDrawerQuery).matches) {
      const origin = navTrigger.current;
      (origin?.isConnected ? origin : document.querySelector<HTMLButtonElement>('.nav-toggle'))?.focus({preventScroll: true});
    }
  }
  function openSidebarImport(button: HTMLButtonElement) {
    importReturnTarget.current = navOpen ? navTrigger.current : button;
    setNavOpen(false);
    setImportOpen(true);
  }
  function closeImport() {
    setImportOpen(false);
    const target = importReturnTarget.current;
    importReturnTarget.current = null;
    if (target) requestAnimationFrame(() => {
      if (target.isConnected) target.focus({ preventScroll: true });
    });
  }
  useEffect(() => {
    const media = matchMedia(navigationDrawerQuery);
    const closeWideDrawer = () => { if (!media.matches) setNavOpen(false); };
    media.addEventListener('change', closeWideDrawer);
    return () => media.removeEventListener('change', closeWideDrawer);
  }, []);
  useLayoutEffect(() => {if(!page)return;const anchor=scrollAnchor.current,retained=anchor?.bookId===page.bookId&&anchor.version===page.version&&anchor.navigationRevision===page.navigationRevision&&anchor.position>=page.start&&anchor.position<page.end;restoreReadingPosition(sourcePaper.current,sourceContent.current,retained?anchor.position:page.position,retained?anchor.offset:undefined);}, [page?.start, page?.navigationRevision, book?.id]);
  useEffect(()=>{
    let cancelled=false;sourceRegistrationRef.current=undefined;setSourceRegistration(undefined);
    if(snapshot.sourceConnectionEpoch)void client.registerReadingSource(sourceProducer.current.id,snapshot.sessionId,snapshot.sourceConnectionEpoch).then(epoch=>{
      if(!cancelled){const registration={archiveId:snapshot.sessionId,connectionEpoch:snapshot.sourceConnectionEpoch!,epoch};sourceRegistrationRef.current=registration;setSourceRegistration(registration);}
    }).catch(error=>{if(!cancelled)setLocalError(error instanceof Error?error.message:t("暂时无法确认当前阅读位置"));});
    return()=>{cancelled=true;const registration=sourceRegistrationRef.current;if(registration)void client.releaseReadingSource(sourceProducer.current.id,registration.epoch).catch(()=>{});};
  },[client,snapshot.sessionId,snapshot.sourceConnectionEpoch]);
  useEffect(()=>{
    if(!window.yixuDesktop||!manualWindowVisible||!sourceRegistration||snapshot.sourceOwner)return;
    void client.activateReadingSource(sourceProducer.current.id,sourceRegistration.epoch,true).then(epoch=>{const current=sourceRegistrationRef.current;if(epoch&&current?.archiveId===sourceRegistration.archiveId&&current.connectionEpoch===sourceRegistration.connectionEpoch){const next={...current,epoch};sourceRegistrationRef.current=next;setSourceRegistration(next);}}).catch(()=>{});
  },[client,manualWindowVisible,sourceRegistration,snapshot.sourceOwner]);
  useEffect(() => { setHistoryConversation('');setParagraphPublication(undefined); }, [snapshot.sessionId,book?.id,app.state.partnerId]);
  useEffect(() => { setNoteParagraph(undefined); }, [book?.id, page?.start]);
  useEffect(() => { setBookDetailsOpen(false); }, [book?.id, snapshot.sessionId]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement;
      if (event.key === 'Escape' && navOpen && !document.querySelector('[role="dialog"]') && matchMedia(navigationDrawerQuery).matches) { event.preventDefault(); closeNavigation(); return; }
      if (overlayOpen || (mobileLayout && mobileTab !== 'reading') || element.closest('input,textarea,select,button,[contenteditable=true]')) return;
      if (element !== document.body && !sourcePaper.current?.contains(element)) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); void run(() => client.turnPage(event.key === 'ArrowRight' ? 1 : -1)); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [client, overlayOpen, navOpen, mobileLayout, mobileTab]);
  useEffect(() => { if (!localNotice) return; const timer = setTimeout(() => setLocalNotice(''), 4000); return () => clearTimeout(timer); }, [localNotice]);
  const viewportSource=workbenchSourceIdentity(snapshot);
  useReadingViewport({
    scope:JSON.stringify([snapshot.sessionId,book?.id,page?.start,page?.end,page?.navigationRevision,page?.prepared,snapshot.sourceConnectionEpoch,snapshot.sourceOwner?.epoch,sourceRegistration?.epoch,fontSize,overlayOpen,mobileTab,navOpen,noteParagraph,manualWindowVisible,snapshot.following]),
    enabled:!pauseRequested&&!endingRequested&&snapshot.autoReading?.phase!=='reading'&&snapshot.sourceOwner?.producerId===sourceProducer.current.id&&!!viewportSource&&sourceRegistration?.archiveId===snapshot.sessionId&&sourceRegistration?.connectionEpoch===snapshot.sourceConnectionEpoch,
    element:sourcePaper,
    measure:()=>{const visible=manualReadingVisible()&&!overlayOpen&&!(navOpen&&matchMedia(navigationDrawerQuery).matches)&&!(selectedParagraph&&mobileLayout)&&document.visibilityState==='visible'&&(!mobileLayout||mobileTab==='reading');const range=visible?visibleReadingRange(sourcePaper.current,sourceContent.current,page):undefined;return{visible:visible&&!!range,...(range?{range}:{})};},
    deliver:view=>captureSource(viewportSource!,view.visible,view.range),
    onError:error=>setLocalError(error instanceof Error?error.message:t("暂时无法同步阅读位置，请稍后继续。")),
  });
  function openPositionPicker() {
    const current = client.getSnapshot();
    setPositionDraft(String((current.page?.position ?? current.book?.position ?? 0) + 1));
    setPositionOpen(true);
  }
  function beginFollowing() {
    if(pauseRef.current||endingRef.current)return;
    if(snapshot.sessionArchived){setLocalError(t("这份存档已归档。请打开另一份存档，或新建阅读存档。"));return;}
    const startFromVisible = () => {
      const current = client.getSnapshot();
      if(current.connectionError){setLocalError(t("与本机程序的连接中断了。连接恢复后，请重新开始伴读；已有记录会保留。"));return;}
      const source=workbenchSourceIdentity(snapshot);
      if(!source||!sameWorkbenchSource(source,workbenchSourceIdentity(current))||snapshot.sourceConnectionEpoch!==current.sourceConnectionEpoch){setLocalNotice(t("阅读位置正在切换，请等待当前正文显示后再开始伴读。"));return;}
      if(current.bulkPreparation?.blocked){setRangeOpen(true);return;}
      if (!current.modelReady) { setPartnerSection('model'); return; }
      if(current.backgroundModelReady===false){setSettingsSection('model');return;}
      if (current.app.readingControl?.state === 'stopping') return;
      const range = visibleReadingRange(sourcePaper.current, sourceContent.current, page);
      if (!range) { setLocalError(t("请回到原文，确保正文出现在屏幕上，再开始伴读。")); return; }
      void run(async()=>{const receipt=await captureSource(source,true,range,true);if(receipt.status==='obsolete')setLocalNotice(t("阅读位置已切换，请从当前可见正文开始伴读。"));});
    };
    // On narrow screens the reading pane is hidden while chatting. Restore it
    // before measuring the visible range, without offering hidden text.
    if (matchMedia('(max-width:760px)').matches && mobileTab !== 'reading') {
      setMobileTab('reading'); requestAnimationFrame(startFromVisible);
    } else startFromVisible();
  }
  async function importFile(file: File) {
    if(client.importFile)await client.importFile(file);
    else if (/\.json$/i.test(file.name)) await client.importBackup(await file.text());
    else await client.importTxt(file.name, decodeBook(await file.arrayBuffer()),sourceFileFromSelection(file));
    if (/\.json$/i.test(file.name)) setLocalNotice(t("已创建独立阅读存档，原存档保留。"));
  }
  async function openReadingProject(){
    const desktop=window.yixuDesktop,directory=await desktop?.chooseReadingProjectDirectory?.();
    if(directory&&desktop?.openReadingProjectDirectory){await desktop.openReadingProjectDirectory(directory);setLocalNotice(t("正在保存阅读记录，随后打开所选书籍文件夹…"));}
  }
  async function download(backup = false) {
    const saved=await downloadJSON(async()=>{await drafts.flushCurrentArchive();return backup ? client.exportBackup() : client.exportSession();});
    if(saved==='saved')setLocalNotice(backup ? t("完整共读备份文件已保存。") : t("本次阅读记录已保存。"));
    else if(saved==='requested')setLocalNotice(backup?t("已请求下载完整共读备份，请查看下载文件。"):t("已请求下载本次记录，请查看下载文件。"));
  }
  async function pauseReading(){
    if(pauseRef.current)return;pauseRef.current=true;setPauseRequested(true);
    try{await run(()=>client.pause());}finally{pauseRef.current=false;setPauseRequested(false);}
  }
  async function endReading(){
    if(endingRef.current)return;endingRef.current=true;setEndingRequested(true);
    try{await run(()=>client.stop());}finally{endingRef.current=false;setEndingRequested(false);}
  }
  function closeRangePanel(){
    const current=client.getSnapshot(),progress=current.bulkPreparation,phase=bulkPreparationNoticePhase(progress,!!current.connectionError),attentionKey=bulkPreparationAttentionKey(progress,!!current.connectionError);
    setRangeOpen(false);
    if(progress&&phase){seenBulkNotices.current.add(JSON.stringify([current.sessionId,progress.jobId,phase,attentionKey]));if(phase==='attention')seenBulkNotices.current.add(JSON.stringify([current.sessionId,progress.jobId,'running',undefined]));void client.acknowledgeBulkPreparationNotice(progress.jobId,phase,attentionKey).catch(error=>setLocalError(readableError(error instanceof Error?error.message:String(error))));}
  }
  function send() {
    const text = message.trim();
    if (!text || !book || snapshot.busyAction || stopping || bulkBlocked) return;
    if (!snapshot.modelReady) { setPartnerSection('model'); return; }
    const archiveId = snapshot.sessionId, key = messageKey, submitted = { text: message }, operation = JSON.stringify([archiveId, key, text]);
    if (sendingDrafts.current.has(operation)) return;
    const before = !displayedConversation ? new Set(app.state.chats.filter(chat => chat.bookId === book.id).map(chat => chat.id)) : undefined;
    sendingDrafts.current.add(operation);setSendingMessageKeys(new Set(sendingDrafts.current));
    returnToLatest();
    void run(async () => {
      try { await client.sendMessage(text, false, displayedConversation); drafts.clearSubmitted(archiveId, key, submitted); }
      catch (error) {
        // A first question can create its topic before the model request fails.
        // Use that persisted user message, never a new active topic guessed later.
        const current = client.getSnapshot();
        const created = before && current.sessionId === archiveId ? current.app.state.chats.filter(chat => !before.has(chat.id) && chat.bookId === book.id && chat.role === 'user' && chat.text === text && chat.sessionId) : [];
        if (created.length === 1) drafts.moveSubmitted(archiveId, key, messageDraftKey(book.id, book.version, created[0].sessionId), submitted);
        throw error;
      } finally { sendingDrafts.current.delete(operation);setSendingMessageKeys(new Set(sendingDrafts.current)); }
    });
  }
  function openPublication(chat:PublishedReplyTarget){
    setFocusedPublication(chat.id);setMobileTab('chat');
    if(chat.presentation==='paragraph'&&chat.anchor){
      const paragraph=book&&bookVersionAllowsRange(book,chat.anchor.version,chat.anchor)?paragraphs.find(item=>item.start<chat.anchor!.end&&item.end>chat.anchor!.start):undefined;
      if(paragraph)openParagraph(paragraph.start);
      else{setNoteParagraph(undefined);setParagraphPublication(chat);}
    }else{closeNotes();if(chat.sessionId)setHistoryConversation(chat.sessionId);}
  }
  useEffect(()=>{
    if(!focusedPublication)return;
    chatViewport.pause();
    const element=document.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(focusedPublication)}"], [data-chat-id="${CSS.escape(focusedPublication)}"]`);
    if(!element)return;
    conversationMessages.retain();
    element.scrollIntoView({block:'nearest',behavior:'smooth'});element.setAttribute('tabindex','-1');element.focus({preventScroll:true});setFocusedPublication(undefined);
  },[focusedPublication,noteParagraph,selectedNotes.items,chats,mobileTab]);
  function insertEmoji(emoji:string){
    const input=composer.current,start=input?.selectionStart??message.length,end=input?.selectionEnd??start;
    setMessage(message.slice(0,start)+emoji+message.slice(end));setEmojiOpen(false);
    requestAnimationFrame(()=>{input?.focus();input?.setSelectionRange(start+emoji.length,start+emoji.length);});
  }
  async function saveSettings(draft: SettingsDraft) {
    if (snapshot.mode !== draft.mode) await client.switchMode(draft.mode);
    await client.updateSettings({ api:draft.api,serviceId: draft.serviceId, thinking:draft.thinking,temperature:draft.temperature??null,topP:draft.topP??null, baseUrl: draft.endpoint.trim(), model: draft.model.trim(), apiKey: draft.apiKey || undefined, maxOutput: draft.maxOutput, tokenLimit: draft.tokenLimit, contextLimit: draft.contextLimit, effort: draft.effort, pageChars: draft.pageChars });
    setLocalNotice(draft.mode === 'live' ? t("整理书籍的模型和用量设置已保存。") : t("已保存界面演示设置。"));
  }

  const quietInToolbar = mobileLayout || !!selectedParagraph;
  const quietControl = <button type="button" className="quiet-control" role="switch" aria-label={t("安静模式")}
    aria-checked={quiet} title={quiet ? t("关闭安静模式，允许伙伴主动聊天") : t("开启安静模式，暂停伙伴主动聊天")}
    onClick={() => void run(() => snapshot.readingQuiet === undefined ? client.setQuiet(!quiet) : client.setQuiet())}>
    <Icon name={quiet ? 'quiet' : 'chatting'} size={17}/>
    <span className="quiet-label">{mobileLayout ? t("安静") : t("安静模式")}</span>
    <span className="quiet-state" aria-hidden="true">{quiet ? t("开") : t("关")}</span>
    <span className="quiet-track" aria-hidden="true"><span/></span>
  </button>;
  const integrated = desktop?.integratedTitleBar === true;
  function openSettingsDestination(destination: SettingsDestination) {
    switch (destination) {
      case 'reading': setPreferencesOpen(true); break;
      case 'appearance': setAppearanceOpen(true); break;
      case 'book': setBookDetailsOpen(true); break;
      case 'storage': chooseStorage?.(); break;
      case 'about':
      case 'relationship': setPartnerSection(destination); break;
      case 'chat-model': setPartnerSection('model'); break;
      default: setSettingsSection(destination);
    }
  }
  function closeAppearance() {
    setAppearanceOpen(false);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.application-menus [data-menu="settings"]')?.focus({ preventScroll: true }));
  }
  const applicationMenu = <ApplicationMenu desktop={desktop} blocked={panelOpen} developerMode={developerMode}
    hasBook={!!book} storageBusy={locationBusy} demo={snapshot.mode === 'offline'} onSelect={openSettingsDestination}
    onLibrary={button => openNavigation('books', button)} onVisibility={setMenuVisible} onError={error => setLocalError(readableError(String(error)))} />;
  const fontControls = <>
    <button className="font-size-action" onClick={() => setFontSize(value => Math.max(15, value - 1))} aria-label={t("缩小原文字号")} disabled={fontSize <= 15}>A−</button>
    <button className="font-size-action" onClick={() => setFontSize(value => Math.min(28, value + 1))} aria-label={t("放大原文字号")} disabled={fontSize >= 28}>A+</button>
  </>;
  const workbenchInert = partnerOpen || preferencesOpen || appearanceOpen;
  return <div className={integrated ? 'appearance-shell desktop-frame' : 'appearance-shell'}
    data-theme={theme} data-illustrations={appearance.value.illustrations ? 'on' : 'off'}>
    {integrated && applicationMenu}
    <div className="wb">
    {snapshot.sessionArchived&&<div className="callout amber" role="status">{t("这份存档已归档，不能再添加阅读记录。")}<button className="btn btn-small" onClick={()=>void run(()=>client.createSession(snapshot.mode))}>{t("新建阅读存档")}</button></div>}
    <main className="wb-layout" inert={workbenchInert} aria-hidden={workbenchInert || undefined}>
      <header className="wb-topbar">
        <button className="icon-btn mobile-library" onClick={event => openNavigation(book ? 'directory' : 'books', event.currentTarget)} aria-label={t("打开书架与目录")} title={t("书架与目录")}><Icon name="book" size={18} /></button>
        <nav className="mobile-nav" aria-label={t("工作区")}>
          <button aria-label={t("阅读原文")} aria-pressed={mobileTab === 'reading'} onClick={() => setMobileTab('reading')}>{t("阅读")}</button>
          <button aria-label={t("伙伴交流")} aria-pressed={mobileTab === 'chat'} onClick={() => setMobileTab('chat')}>{t("交流")}</button>
        </nav>
        <div className={`topbar-actions${quietInToolbar ? ' with-quiet' : ''}`}>
          {quietInToolbar && quietControl}
          <div className="conversation-notice-anchor">
            <PublishedReplyPreview client={client} snapshot={snapshot} enabled={manualWindowVisible&&!overlayOpen&&snapshot.sourceOwner?.producerId===sourceProducer.current.id} onOpen={openPublication} onUnreadChange={(_unread,_latest,replies)=>setUnreadReplies(replies??[])} />
            <ReadingStatusControls actionError={localError} onDismissError={()=>setLocalError('')} onReconnect={async()=>{await client.reconnect?.();}} snapshot={snapshot} unreadReplies={unreadReplies} onLocatePending={offset=>void run(()=>client.jumpTo(offset))} onClearUnread={async replies=>{if(book)await client.clearUnreadMessages(book.id,{partnerId:app.state.partnerId,targetIds:replies.map(reply=>reply.id)});}} onOpenReply={openPublication} onConversation={()=>{closeNotes();setMobileTab('chat');requestAnimationFrame(()=>composer.current?.focus());}} onDetails={()=>setDetail('process')} onModels={role=>role==='conversation'?setPartnerSection('model'):setSettingsSection('model')} onRecovery={decision=>performRecovery(client,decision)} onMaintenanceAction={(jobId,action)=>action==="dismiss"?client.dismissMaintenance(jobId):client.restoreMaintenance(jobId)} />
          </div>
          <button className="btn btn-outline btn-small" aria-label={t("导出本次记录")} title={t("导出阅读记录")} onClick={() => void run(() => download())}><Icon name="export" size={16} /><span>{t("导出阅读记录")}</span></button>
          {!integrated && applicationMenu}
        </div>
      </header>
      {navOpen && <button type="button" className="nav-backdrop" tabIndex={-1} aria-label={t("关闭目录")} onClick={closeNavigation} />}
      <aside ref={sidebar} className={`sidebar${navOpen ? ' nav-open' : ''}`} aria-label={t("书架与目录")}>
        {!integrated && <div className="brand">
          <button className="brand-mark" onClick={event => openNavigation('books', event.currentTarget)} aria-label={t("打开书架与目录")}><img src={appIcon} width={32} height={32} alt="" /></button>
          <div><h1>{t("宜序伴读")}</h1>{snapshot.mode === 'offline' && <small>{t("界面演示")}</small>}</div>
        </div>}
        <section className="sidebar-books">
          <div className="side-heading">
            <h2><button type="button" className="shelf-toggle" aria-expanded={shelfExpanded} aria-controls="shelf-contents" onClick={() => setShelfPreference(!shelfExpanded)}>
              <Icon name="book" size={16}/><span>{t("我的书架")}</span><Icon name="chevron" size={14}/>
            </button></h2>
            <button type="button" className="icon-btn nav-dismiss" aria-label={t("关闭书架与目录")} onClick={closeNavigation}><Icon name="close" size={16}/></button>
          </div>
          <div id="shelf-contents" className="shelf-contents" hidden={!shelfExpanded}>
            {!book && !libraryBooks.length && <p className="side-empty">{t("还没有添加书籍")}</p>}
            {desktop?.chooseReadingProjectDirectory && <div className="book-directory-actions">
              <button type="button" className="text-action" disabled={locationBusy} onClick={() => void run(openReadingProject)}>{t("打开书籍文件夹")}</button>
              {desktopWindow.readingProjectOpen && desktop.useLocalLibrary && <button type="button" className="text-action" disabled={locationBusy} onClick={() => void run(() => desktop.useLocalLibrary!())}>{t("返回本机书架")}</button>}
            </div>}
            {!!libraryBooks.length && <div className="book-list">{libraryBooks.map(item => <button key={item.id} className={`book-item${item.id === book?.id ? ' selected' : ''}`} onClick={() => void run(async () => {
              await client.selectBook(item.id);
              setChapterSearch('');
              closeNavigation();
            })}>
              <div className="book-cover"><Icon name="book" size={17}/></div><div><strong>{item.title}</strong><small>{t("{0} 个目录项", number(item.directory?.entries.length ?? item.chapters.length))}</small></div>
            </button>)}</div>}
            {!!availableSources.length && <details className="shelf-examples">
              <summary>{t("示例阅读存档")}</summary>
              {availableSources.map(source => <button key={source.id} className="book-item" disabled={source.available === false || snapshot.busyAction} onClick={() => void run(() => client.importSource(source.id), t("已创建独立阅读存档，原存档保留。"))}>
                <Icon name="history" size={16}/><strong>{source.title}</strong>
              </button>)}
            </details>}
          </div>
        </section>
        <div className="sidebar-divider" />
        <section className="sidebar-directory">
          <div className="side-heading">
            <h2>{t("章节目录")}</h2>
            {book && <button className="text-action" onClick={openPositionPicker}>{t("选择阅读位置")}<Icon name="chevron" size={11} /></button>}
          </div>
          {book && <div className="chapter-search">
            <Icon name="search" size={14} />
            <input aria-label={t("搜索章节")} placeholder={t("查找章节")} value={chapterSearch} onChange={event => setChapterSearch(event.target.value)} />
          </div>}
          <div className="sidebar-directory-body">
            <div className="sidebar-illustration" aria-hidden="true" />
            {book
              ? <BookDirectory book={book} position={page?.position ?? book.position} search={chapterSearch} onClearSearch={() => setChapterSearch('')}
                  onSelect={start => { void run(async () => { await client.jumpTo(start); closeNavigation(); }); }} />
              : <p className="side-empty">{t("添加书籍后显示目录")}</p>}
          </div>
        </section>
        <div className="sidebar-bottom">
          <button type="button" className="sidebar-add-book" aria-haspopup="dialog" onClick={event => openSidebarImport(event.currentTarget)}>
            <Icon name="plus" size={15}/>{t("添加书籍")}
          </button>
          {chooseStorage && <button type="button" className="text-action sidebar-location" disabled={locationBusy} onClick={chooseStorage}>
            <Icon name="folder" size={15}/>{t("阅读存档位置")}<Icon name="chevron" size={12}/>
          </button>}
          <button type="button" className="text-action" onClick={() => setDetail('sessions')}><Icon name="history" size={13}/>{t("查看阅读存档")}</button>
        </div>
      </aside>
      <section className={`reader-column${mobileTab !== 'reading' ? ' mobile-hidden' : ''}`} aria-label={t("原文阅读区")}><div className="reader-heading">
        <h2 title={book?.title}>{book?.title ?? t("阅读原文")}</h2>
        <div className="reading-options">
          {!mobileLayout && <button type="button" className="icon-btn nav-toggle" aria-label={t("打开目录")} onClick={event => openNavigation('directory', event.currentTarget)}><Icon name="folder" size={16}/></button>}
          {book && <>
            <button className="text-action book-info-button" aria-haspopup="dialog" onClick={() => setBookDetailsOpen(true)}>{t("书籍信息")}</button>
            <button className="text-action" onClick={() => setRangeOpen(true)}>{t("前文整理")}</button>
            <button className="text-action" aria-expanded={progressOpen} aria-controls="reading-progress-detail" onClick={() => setProgressOpen(!progressOpen)}>{t("阅读进度")}</button>
            {fontControls}
          </>}
        </div>
      </div>
      {book && <div id="reading-progress-detail" hidden={!progressOpen}>
        <div className="reading-status">
          <div><span>{t("你正在看")}</span><strong>{page?.chapterTitle ?? (snapshot.pageLoading ? t("正在载入正文…") : t("正文暂未载入"))}</strong>
            <small>{t("全书位置 {0}%", Math.round(browsePercent))}</small>
            <button className="text-action" onClick={openPositionPicker}>{t("调整阅读位置")}</button>
          </div>
          <div><span>{t("伙伴可以读到哪里")}</span>
            <strong>{knownChars ? t("本书已允许阅读 {0} 字", number(knownChars)) : t("还没有允许伙伴阅读的正文")}</strong>
            <button className="text-action" onClick={() => setRangeOpen(true)}>{snapshot.bulkPreparation ? t("查看前文整理") : t("选择已读前文")}</button>
          </div>
          <div><span>{snapshot.mode === 'offline' ? t("演示整理进度") : t("伙伴对这部分正文的理解")}</span>
            <strong>{!page?.coverage ? t("暂时没有进度记录") : !page.coverage.allowedChars ? t("尚未整理")
              : page.coverage.missingChars ? t("已允许的正文中，还有 {0} 字待整理", number(page.coverage.missingChars))
              : t("已整理允许阅读的 {0} 字", number(page.coverage.allowedChars))}</strong>
            <button className="text-action" onClick={() => setDetail('understanding')}>{t("查看伙伴理解")}</button>
          </div>
        </div>
      </div>}
      <article {...workbenchAutomationAttributes({...snapshot,error:localError||snapshot.error},!overlayOpen&&(!matchMedia('(max-width:760px)').matches||mobileTab==='reading'))} className="reader-paper" ref={sourcePaper} tabIndex={0} role="region" aria-label={t("原文滚动区")} aria-busy={snapshot.pageLoading||undefined}>{snapshot.pageLoading&&<p className="inline-note" role="status">{readerPage?t("正在载入章节，当前仍显示「{0}」",readerPage.chapterTitle):t("正在载入本章正文")}</p>}{readerPage ? <div className="paper-content" inert={!page} ref={sourceContent} style={{ fontSize }}>{!readerParagraphs.some(paragraph => paragraph.heading) && <h1 className="chapter-title">{readerPage.chapterTitle}</h1>}{readerParagraphs.map(paragraph => paragraph.heading ? <h1 className="chapter-title" key={paragraph.start}>{paragraph.text}</h1> : <p className={`reading-paragraph${noteParagraph === paragraph.start ? ' selected-for-note' : ''}`} key={paragraph.start}><span className={paragraph.fragment?"paragraph-text-action paragraph-fragment":"paragraph-text-action"} title={paragraph.fragment?t("这个长段落分段显示，这一部分暂时不能写段评。"):undefined} data-reading-fragment={paragraph.fragment||undefined} data-reading-start={paragraph.start} data-reading-end={paragraph.end} role={paragraph.fragment?undefined:"button"} tabIndex={paragraph.fragment?undefined:0} aria-label={paragraph.fragment?undefined:t("查看本段段评")} onClick={event => { if (paragraph.fragment || event.detail > 1 || !window.getSelection()?.isCollapsed) return; openParagraph(paragraph.start, event.currentTarget); }} onKeyDown={event => { if (!paragraph.fragment&&(event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openParagraph(paragraph.start, event.currentTarget, true); } }}>{paragraph.text}</span>{!paragraph.fragment&&notesFor(paragraph).length > 0 && <button className="paragraph-note-count has-notes" aria-label={t("查看本段段评，{0}条",notesFor(paragraph).length)} title={t("查看本段段评")} onClick={event => openParagraph(paragraph.start, event.currentTarget, event.detail === 0)}><span>{notesFor(paragraph).length}</span></button>}</p>)}<nav className="chapter-navigation" aria-label={t("章末导航")}><button className="btn btn-outline" disabled={!page || readerPage.previousChapterStart === undefined} onClick={() => void run(() => client.turnPage(-1))}>{t("上一章")}</button><button className="btn btn-outline" onClick={event => openNavigation('directory', event.currentTarget)}>{t("目录")}</button><button className="btn btn-outline" disabled={!page || readerPage.nextChapterStart === undefined} onClick={() => void run(() => client.turnPage(1))}>{t("下一章")}</button></nav></div> : book ? <div className="reader-empty">{snapshot.pageLoading?t("正在载入本章正文"):t("本章正文尚未载入，请从目录重新选择章节。")}</div> : <EmptyReader onImport={() => setImportOpen(true)} onChooseStorage={chooseStorage} storageBusy={locationBusy} />}</article>
      {book && <>
        <div className="reading-position-line" role="meter" aria-label={t("全书浏览位置")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(browsePercent)}>
          <span style={{width: `${browsePercent}%`}}/>
        </div>
        <div className="reader-controls"><div className="material-actions">{stopping ? <button className="btn btn-subtle btn-small" disabled><span className="busy-dot" />{t("正在收取回复并保存记录")}</button> : pauseRequested ? <button className="btn btn-subtle btn-small" disabled><Icon name="pause" size={13}/>{t("正在暂停…")}</button> : snapshot.following && !paused ? <button className="btn btn-subtle btn-small" onClick={() => void pauseReading()}><Icon name="pause" size={13} />{t("暂停伴读")}</button> : <button className="btn btn-subtle btn-small" disabled={bulkBlocked || pauseRequested || !page || snapshot.pageLoading || snapshot.busyAction || stopping} onClick={beginFollowing}><Icon name="play" size={13} />{readingSession ? t("继续伴读") : t("开始伴读")}</button>}{activeSession && <button className="btn btn-small" disabled={stopping} onClick={() => void endReading()} title={t("结束本次共读并保存已有记录")}><Icon name="stop" size={13} />{t("结束本次共读")}</button>}</div></div>
      </>}
      </section>
      <aside className={`companion-column${mobileTab !== 'chat' ? ' mobile-hidden' : ''}`} aria-label={t("伙伴交流区")}><div className="companion-chat-pane" aria-hidden={!!selectedParagraph && !matchMedia('(max-width:760px)').matches} inert={!!selectedParagraph && !matchMedia('(max-width:760px)').matches}><header className="companion-header"><div className="companion-title-row"><button className="companion-id companion-profile-entry" onClick={() => setPartnerSection('about')} aria-label={t("查看{0}的资料",partner?.name ?? t("阅读伙伴"))}><PartnerAvatar client={client} avatar={partner?.avatar} name={partner?.name ?? t("阅读伙伴")} /><span><h2>{partner?.name ?? t("阅读伙伴")}</h2><p>{!book?t("阅读伙伴"):partnerThinking?t("正在思考…"):stopping?t("正在结束共读"):paused?t("伴读已暂停"):snapshot.following?t("一起读书"):activeSession?.mode==='discussion'?t("交流中"):t("随时可以聊聊")}</p></span><Icon name="chevron" size={14} /></button></div>{!quietInToolbar && quietControl}</header>
      {book && <div className="chat-session-selector"><span>{t("伙伴交流")}</span><select aria-label={t("浏览话题与交流")} value={displayedConversation ?? ""} onChange={event => setHistoryConversation(event.target.value)}>{!conversations.length && <option value="">{t("尚无话题")}</option>}{conversations.map(conversation => <option key={conversation.id} value={conversation.id}>{conversation.id === activeConversation ? t("当前 · ") : t("历史 · ")}{conversation.title}</option>)}</select><button className="icon-btn" aria-label={t("重命名话题")} disabled={!displayedConversation || busy} onClick={() => { setConversationName(conversations.find(item => item.id === displayedConversation)?.title ?? ''); setRenameOpen(true); }}><Icon name="settings" size={13} /></button><button className="icon-btn" aria-label={t("新建对话")} title={t("新建独立对话，原有记录保留")} disabled={!book || busy} onClick={() => void run(async () => {await client.newDiscussion();setHistoryConversation('');})}><Icon name="plus" size={13} /></button></div>}{previousConversation&&<div className="conversation-continuity"><button className="text-action" onClick={()=>setHistoryConversation(previousConversation.id)} aria-label={t("查看上一段交流")}>{t("查看上一个话题「{0}」", previousConversation.title)}</button></div>}<div className="companion-conversation" ref={chatViewport.scroller} tabIndex={0} aria-label={t("交流记录")} aria-live="polite">{snapshot.importedHistory && <div className="conversation-intro">{snapshot.importedHistory.includes('功能检查') ? t("已导入以前的阅读资料，测试时的对话已单独标出。") : t("已导入以前的阅读资料，新的交流保存在当前存档。")}</div>}{conversationMessages.hasEarlier&&<button className="chat-history-more text-action" disabled={conversationMessages.loading} onClick={()=>{chatViewport.pause();void conversationMessages.loadEarlier();}}>{conversationMessages.loading?t("正在读取历史交流…"):t("查看更早的消息")}</button>}{conversationMessages.error&&<p className="form-error" role="alert">{conversationMessages.error}<button className="text-action" onClick={()=>void conversationMessages.retry()}>{t("重试")}</button></p>}{!chats.length && !conversationStreams.length && <div className="chat-empty"><Icon name="chat" size={28} /><p>{!book ? t("选好书后，在这里和伙伴聊聊。") : snapshot.mode === 'offline' ? t("当前使用演示回复。") : t("还没有聊天记录。")}</p></div>}{entries.map(({key,chat,stream})=>{
        const questionId=chat?.replyTo??stream?.questionId,question=questionId&&chats.find(item=>item.id===questionId);
        const interrupted=!!latestQuestion&&
          (questionId?questionId!==latestQuestion.id&&(!question||question.displayOrder<latestQuestion.displayOrder):!!chat&&chat.displayOrder<latestQuestion.displayOrder);
        const animated=!!stream||!!chat&&chat.displayOrder>initialDisplay.current.through;
        return <ChatMessage key={chatScope+key} chat={chat} stream={stream} snapshot={snapshot} client={client} visible={chatVisible} followingLatest={chatViewport.following&&!conversationMessages.retained} animated={animated} interrupted={interrupted}
          onRecovery={decision=>run(()=>performRecovery(client,decision))} onExpand={()=>{if(chat)void run(()=>client.expandReply(chat.id));}}/>;
      })}</div>{conversationMessages.retained&&<button className="chat-new-messages" onClick={returnToLatest}>{conversationMessages.hasNewer||conversationStreams.length?t("有新交流 · 查看最新"):t("返回最新交流")}</button>}{!conversationMessages.retained&&chatViewport.pending > 0 && <button className="chat-new-messages" onClick={chatViewport.latest}>{t("{0} 条新消息 · 查看最新", chatViewport.pending)}</button>}
      <div className="composer-wrap">{bulkBlocked&&<p className="inline-note">{t("前文整理完成后就能发送，草稿会保留。")}<button className="text-action" onClick={()=>setRangeOpen(true)}>{t("查看进度")}</button></p>}{displayedConversation && displayedConversation !== activeConversation && <p className="inline-note" style={{ marginBottom: 9 }}>{t("发送消息会接着这个旧话题聊。")}</p>}{mobileLayout && busy && <div style={{ display: 'flex', gap: 7, marginBottom: 10 }}><button className="btn btn-outline btn-small" disabled={paused || stopping} onClick={() => void pauseReading()}><Icon name="pause" size={12} />{t("暂停伴读")}</button><button className="btn btn-small" disabled={stopping} onClick={() => void endReading()}><Icon name="stop" size={12} />{t("结束本次共读")}</button></div>}{mobileLayout && !stopping && book && readingSession && (paused || !snapshot.following) && <button className="btn btn-subtle btn-small" style={{ marginBottom: 10 }} disabled={bulkBlocked || pauseRequested || snapshot.pageLoading || snapshot.busyAction} onClick={beginFollowing}><Icon name="play" size={12} />{t("继续伴读")}</button>}<div className="composer"><textarea ref={composer} aria-label={t("和伙伴聊聊")} value={message} onChange={event => setMessage(event.target.value)} placeholder={book ? t("和{0}聊聊…", partner?.name ?? t("伙伴")) : t("添加书籍后可交流")} disabled={!book} rows={2} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />{emojiOpen&&<EmojiPicker anchor={emojiTrigger.current} onSelect={insertEmoji} onClose={()=>setEmojiOpen(false)}/>}<div className="composer-bottom"><button ref={emojiTrigger} type="button" className="icon-btn" disabled={!book} aria-label={t("插入表情")} aria-expanded={emojiOpen} onClick={()=>setEmojiOpen(value=>!value)}>☺</button>{book && <small className="keyboard-hint" role="status">{sendingMessageKeys.has(JSON.stringify([snapshot.sessionId,messageKey,message.trim()]))?t("正在发送…"):t("Enter 发送 · Shift + Enter 换行")}</small>}<button className="send-button" aria-label={t("发送消息")} disabled={bulkBlocked || !book || !message.trim() || snapshot.busyAction || stopping || sendingMessageKeys.has(JSON.stringify([snapshot.sessionId,messageKey,message.trim()]))} onClick={send}><Icon name="arrow" size={17} /></button></div></div>{book && <div className="companion-footnote"><button className="text-action" onClick={() => setDetail('process')}>{t("查看处理详情")}<Icon name="chevron" size={10} /></button></div>}</div></div>{selectedParagraph && !matchMedia('(max-width:760px)').matches && <ParagraphNotesPanel presentationVisible={manualWindowVisible&&snapshot.sourceOwner?.producerId===sourceProducer.current.id} inline key={selectedNoteKey} client={client} snapshot={snapshot} paragraph={selectedParagraph} {...noteDraftProps} comments={selectedNotes.items.filter(comment=>comment.anchor.start<selectedParagraph.end&&comment.anchor.end>selectedParagraph.start)} error={selectedNotes.error} loading={selectedNotes.loading} onClose={closeNotes} onConversation={(id,chatId) => { if (id) setHistoryConversation(id); if(chatId)setFocusedPublication(chatId); setMobileTab('chat'); }} />}</aside>
    </main>
    {localNotice && <Notice text={localNotice} onClose={() => setLocalNotice('')} />}
    {importOpen && <ImportDialog onClose={closeImport} onFile={importFile} onText={(title, text) => client.importTxt(title, text)} />}
    {bookDetailsOpen && book && <BookDetailsPanel key={book.id} book={book} onGetProjectLocations={()=>client.getBookProjectLocations()} onSaveProjectCopy={parentDirectory=>client.saveBookProjectCopy(book.id,parentDirectory)} backgroundModelReady={snapshot.backgroundModelReady} onRecognizeDirectory={async useModel=>{await client.recognizeBookDirectory(book.id,useModel);}} onClose={()=>setBookDetailsOpen(false)} onRename={title=>client.renameBook(book.id,title)} onExtend={(raw,sourceFile)=>client.extendBookSource(book.id,raw,undefined,sourceFile)} onExtendFile={client.extendBookSourceFile?file=>client.extendBookSourceFile!(book.id,file):undefined} />}
    {preferencesOpen && <Dialog title={t("阅读偏好")} onClose={() => setPreferencesOpen(false)}>
      <div className="reading-preference-row"><span>{t("正文字号")}</span><div className="preference-type-size">{fontControls}<output aria-live="polite">{fontSize}</output></div></div>
      <div className="reading-preference-row">{quietControl}</div>
    </Dialog>}
    {appearanceOpen && <AppearanceSettings appearance={appearance} onClose={closeAppearance} />}
    {settingsOpen && <SettingsPanel initialSection={settingsSection} language={language} onLanguageChange={async value=>{await client.setLanguage(value,true);setInterfaceLanguage(value);void window.yixuDesktop?.setLanguage?.(value).catch(()=>{});}} developerContent={<section aria-label={t("开发者选项")}><h3>{t("自动伴读")}</h3>{!snapshot.modelReady&&<div className="callout amber">{t("请先为这位伙伴选择聊天使用的模型。")}<button className="text-action" onClick={()=>{setSettingsSection(undefined);setPartnerSection('model');}}>{t("前往伙伴设置")}</button></div>}<p className="form-hint">{t("按设定的速度翻页，到指定章节或用量上限时停止。")}</p><p className="form-hint">{t("开始后可能产生费用。停止翻页后，已经发出的请求仍会收取并保存。")}</p><AutoReadingControls client={client} snapshot={snapshot} onStart={async settings=>{await startAutomatic(settings);if(client.getSnapshot().autoReading?.phase==='reading')setSettingsSection(undefined);}} onError={setLocalError}/></section>} developerMode={developerMode} initial={{ api:snapshot.settings.api,thinking:snapshot.settings.thinking,temperature:snapshot.settings.temperature??undefined,topP:snapshot.settings.topP??undefined, serviceId: snapshot.settings.serviceId, mode: snapshot.mode, endpoint: snapshot.settings.model === 'offline-ui-rehearsal' ? '' : snapshot.settings.baseUrl, model: snapshot.settings.model === 'offline-ui-rehearsal' ? 'gpt-6-luna' : snapshot.settings.model, effort: snapshot.settings.effort, apiKey: '', tokenLimit: snapshot.settings.tokenLimit, maxOutput: snapshot.settings.maxOutput, contextLimit: snapshot.settings.contextLimit, pageChars: snapshot.settings.pageChars }} secretPresent={snapshot.hasKey} modelReady={snapshot.backgroundModelReady??snapshot.modelReady} services={snapshot.services} onRefreshServices={() => client.refreshServices()} onUseService={async id => { const selected=await client.useService(id),next=client.getSnapshot(); return { api:selected.api,thinking:selected.thinking,temperature:selected.temperature,topP:selected.topP,serviceId: selected.id, mode: next.mode, endpoint: selected.baseUrl, model: selected.model, effort: selected.effort ?? next.settings.effort, apiKey: '', tokenLimit: next.settings.tokenLimit, maxOutput: selected.maxOutput ?? next.settings.maxOutput, contextLimit: selected.contextLimit ?? next.settings.contextLimit, pageChars: next.settings.pageChars }; }} onSave={saveSettings} onClose={() => { client.discardServiceSelection(); setSettingsSection(undefined); }} />}
    {detail && <DetailPanel client={client} snapshot={snapshot} tab={detail} onTab={setDetail} onClose={() => setDetail(undefined)} onAction={action => void run(action)} onExport={backup => void run(() => download(backup))} onSettings={() => { setDetail(undefined); setSettingsSection('budget'); }} />}
    {positionOpen && <Dialog title={t("选择阅读位置")} onClose={() => setPositionOpen(false)}><p className="callout">{t("跳章只改变你正在看的位置。伴读开启时，伙伴会跟读跳转后看到的正文；跳过的内容需要你另行确认。")}</p><label className="form-field"><span>{t("跳到章节")}</span><select value={positionChapter} onChange={event => setPositionDraft(String((book?.chapters.find(item => item.index === Number(event.target.value))?.start ?? 0) + 1))}>{book?.chapters.map(chapter => <option key={chapter.index} value={chapter.index}>{chapter.title}</option>)}</select></label><details className="exact-range"><summary>{t("按全书字序跳转")}</summary><label className="form-field"><span>{t("全书第几个字符（1 至 {0}）", number(length))}</span><input type="number" value={positionDraft} min={1} max={length} onChange={event => setPositionDraft(event.target.value)} /></label></details><button className="btn btn-primary" onClick={() => { const target = Number(positionDraft) - 1; if (!Number.isSafeInteger(target) || target < 0 || target >= length) { setLocalError(t("请输入原文范围内的整数位置。")); return; } void run(async () => { await client.jumpTo(target); setPositionOpen(false); }); }}>{t("前往这个位置")}<Icon name="arrow" size={15} /></button></Dialog>}
    {partnerOpen && <PartnerPanel initialSection={partnerSection} client={client} snapshot={snapshot} onClose={() => setPartnerSection(undefined)} />}
    {selectedParagraph && matchMedia('(max-width:760px)').matches && <ParagraphNotesPanel presentationVisible={manualWindowVisible&&snapshot.sourceOwner?.producerId===sourceProducer.current.id} key={selectedNoteKey} client={client} snapshot={snapshot} paragraph={selectedParagraph} {...noteDraftProps} comments={selectedNotes.items.filter(comment=>comment.anchor.start<selectedParagraph.end&&comment.anchor.end>selectedParagraph.start)} error={selectedNotes.error} loading={selectedNotes.loading} onClose={closeNotes} onConversation={(id,chatId) => { if (id) setHistoryConversation(id); if(chatId)setFocusedPublication(chatId); setMobileTab('chat'); }} />}
    {rangeOpen && <ReadingRangePanel key={snapshot.sessionId+book?.id} client={client} snapshot={snapshot} onModalChange={setRangeModalOpen} hidden={settingsOpen} onSettings={()=>setSettingsSection('model')} onStartReading={()=>{closeRangePanel();requestAnimationFrame(beginFollowing);}} onClose={closeRangePanel} />}
    {renameOpen && <Dialog title={t("重命名话题")} onClose={() => setRenameOpen(false)}><label className="form-field"><span>{t("话题名称")}</span><input value={conversationName} maxLength={300} onChange={event => setConversationName(event.target.value)} /></label><button className="btn btn-primary" disabled={!conversationName.trim()} onClick={() => void run(async () => { if (displayedConversation) await client.renameConversation(displayedConversation, conversationName); setRenameOpen(false); })}>{t("保存名称")}</button></Dialog>}
    </div>
  </div>;
}

export function ChatMessage({chat,stream,snapshot,client,visible,followingLatest=true,animated=false,interrupted=false,onRecovery,onExpand}:{chat?:ChatSummary;stream?:StreamingReply;snapshot:WorkbenchSnapshot;client:WorkbenchClient;visible:boolean;followingLatest?:boolean;animated?:boolean;interrupted?:boolean;onRecovery:(decision:ReadingRecoveryCapability)=>Promise<void>;onExpand:()=>void}) {
  const [reacting,setReacting]=useState(false),[reactionError,setReactionError]=useState(''),[recovering,setRecovering]=useState(false);
  const reactionRequest=useRef(false),recoveryRequest=useRef(false);
  if(!chat){
    if(!stream)return null;
    return <article className="chat-message assistant" data-reply-request-id={stream.requestId}>
      <div className="chat-meta"><PartnerMessageAuthor client={client} partners={snapshot.app.state.partners} partnerId={stream.partnerId}/>
        <span>{stream.state==='saving'?t('正在保存回应…'):stream.state==='incomplete'?t('已收到的内容保留在这里'):t('正在回应…')}</span>
      </div>
      {stream.chatDisplay?<ChatReplyBody key="reply" streamId={stream.requestId} text={stream.text} display={stream.chatDisplay} client={client} visible={visible} followingLatest={followingLatest} animated={animated} interrupted={interrupted}/>:<MarkdownMessage key="reply" text={stream.text}/>}
    </article>;
  }
  const timing=snapshot.timings[chat.id];
  const reactions=chat.emojiReactions;
  const source=chat.expressionAnchor??(chat.readingReaction?chat.formationRanges?.at(-1):undefined),sourceBook=snapshot.app.state.books.find(book=>book.id===chat.bookId),sourceChapter=source&&sourceBook?.chapters.find(chapter=>chapter.start<=source.start&&chapter.end>source.start);
  const toggleReaction=async(emoji:string,active:boolean)=>{if(reactionRequest.current)return;reactionRequest.current=true;setReacting(true);setReactionError('');try{await client.setMessageEmojiReaction(chat.bookId,chat.id,emoji,active);}catch(error){setReactionError(readableError(error instanceof Error?error.message:String(error)));}finally{reactionRequest.current=false;setReacting(false);}};
  const progress=projectReplyProgress(snapshot,chat.id,{requested:recovering,question:chat});
  const recoveries=snapshot.app.activities.filter(activity=>shouldShowCurrentRecovery(activity,snapshot.app)).map(availableRecovery).filter((decision):decision is NonNullable<ReturnType<typeof availableRecovery>>=>!!decision&&decision.target?.kind==='question'&&decision.target.questionId===chat.id);
  const recover=async(decision:ReadingRecoveryCapability)=>{if(recoveryRequest.current||progress.running||snapshot.bulkPreparation?.blocked)return;recoveryRequest.current=true;setRecovering(true);try{await onRecovery(decision);}finally{recoveryRequest.current=false;setRecovering(false);}};
  const historicalCheck = snapshot.importedHistory?.includes('功能检查') && chat.createdAt < (snapshot.sessions.find(item => item.id === snapshot.sessionId)?.createdAt ?? 0);
  return <article className={'chat-message message-actions-host '+chat.role} data-chat-id={chat.id}>
    <div className="chat-meta">{chat.role === 'assistant' ? <PartnerMessageAuthor client={client} partners={snapshot.app.state.partners} partnerId={chat.partnerId} /> : <span>{t("我")}</span>}{historicalCheck && <small>{t("以前的测试对话")}</small>}<time dateTime={new Date(chat.createdAt).toISOString()}>{time(chat.createdAt)}</time>{source&&sourceChapter&&<button className="text-action" title={t("查看这条发言对应的原文")} onClick={()=>void client.jumpTo(source.start).catch(error=>setReactionError(readableError(String(error))))}>{sourceChapter.title}</button>}</div>
    {chat.chatDisplay?<ChatReplyBody key="reply" chat={chat} text={chat.text} display={chat.chatDisplay} client={client} visible={visible} followingLatest={followingLatest} timing={timing} animated={animated} interrupted={interrupted}/>:<div key="reply" className={'chat-body'+(isEmojiOnlyText(chat.text)?' emoji-only-text':'')}>{chat.role==='assistant'&&chat.text.trim()?<ReplyVisibility chatId={chat.id} client={client} text={chat.text} visible={visible} recordTiming={!!timing} confirmed={timing?.visibleAt!==undefined} message={chat}/>:<MarkdownMessage text={chat.text}/>}</div>}
    <MessageEmojiReactions allowAdd={false} reactions={reactions} disabled={reacting} actorNames={Object.fromEntries(snapshot.app.state.partners.map(item=>[item.id,item.name]))} onToggle={(emoji,active)=>void toggleReaction(emoji,active)}/>
    <MessageActions target={{id:chat.id,kind:'chat',role:chat.role,text:chat.text,bookId:chat.bookId,partnerId:chat.partnerId,conversationId:chat.sessionId}} reactionDisabled={reacting} onReaction={emoji=>void toggleReaction(emoji,true)}>{chat.role==='assistant'&&chat.expansionOffered&&<button className="message-action message-action-text" disabled={!!snapshot.bulkPreparation?.blocked} onClick={onExpand}>{t("展开聊聊")}</button>}</MessageActions>
    {reactionError&&<p className="form-error" role="alert">{reactionError}</p>}
    {chat.role==='user'&&!['complete','idle'].includes(progress.status)&&<ReplyProgress snapshot={snapshot} questionId={chat.id} question={chat} requested={recovering}/>}
    {chat.role==='user'&&!progress.running&&recoveries.length>0&&<div className="reply-delivery reply-recovery-actions">{recoveries.map(decision=><button key={JSON.stringify(decision.target)} className="text-action" disabled={recovering||!!snapshot.bulkPreparation?.blocked} onClick={()=>void recover(decision)}>{recoveryActionLabel(decision)}</button>)}</div>}
  </article>;
}

function PublishedViewPanel({snapshot}:{snapshot:WorkbenchSnapshot}){
  const progress=snapshot.app.readingViews?.find(v=>v.bookId===snapshot.book?.id)?.progress;
  if(!progress)return null;
  const labels = {overview: t("已读故事概览"), current: t("当前状态"), topic: t("相关主题"), arc: t("故事线")};
  const titleFor = (kind: keyof typeof labels, key?: string) => {
    const label = labels[kind] ?? t("相关概要");
    const defaultKey = key === kind || ((kind === 'overview' || kind === 'current') && (key === 'main' || key === 'all'));
    return key && !defaultKey ? label + ' · ' + key : label;
  };
  const rangeText = (range: { start: number; end: number }) => {
    const chapters = snapshot.book?.chapters;
    const first = chapters?.find(chapter => chapter.start <= range.start && range.start < chapter.end);
    const last = chapters?.find(chapter => chapter.start < range.end && range.end <= chapter.end);
    const location = first && last && first !== last ? first.title + ' — ' + last.title : first?.title;
    const positions = t("全书第 {0} 至 {1} 个字符", number(range.start + 1), number(range.end));
    return location ? location + ' · ' + positions : positions;
  };
  const gap = progress.uncheckedRanges.reduce((n, range) => n + range.end - range.start, 0);
  return <section className="memory-section"><h3>{t("阅读概要")}</h3>
    {!progress.views.length && <p>{t("还没有阅读概要。你可以继续和伙伴聊书。")}</p>}
    {progress.views.map(view => <details key={view.id}>
      <summary>{titleFor(view.kind, view.key)}</summary>
      <p style={{whiteSpace:'pre-wrap'}}>{view.text}</p>
      {view.lagging && <p>{t("伙伴后来有了新的理解，这份概要还没更新。")}</p>}
      <details><summary>{t("这份概要参考了什么")}</summary>
        <p>{t("已核对 {0} 字原文，直接参考了 {1} 条交流。", number(view.ranges.reduce((n,r) => n + r.end-r.start, 0)), number(view.chatIds.length))}</p>
        {view.adoptedMemories === undefined ? <p>{t("这份旧概要没有记录参考过哪些阅读笔记。")}</p> :
          view.adoptedMemories.map(memory => <p key={memory.id}><strong>{memory.title ?? t("阅读笔记")}</strong><br/>
            {memory.formationRanges.length ? t("写下这份笔记时读到的原文：{0}", memory.formationRanges.map(rangeText).join('、')) : t("这份笔记没有记录当时的阅读范围。")}
          </p>)}
      </details>
    </details>)}
    {!!gap && <p>{t("你已确认读过的原文中，还有 {0} 字没有概要核对记录。", number(gap))}</p>}
    {!!progress.unabsorbedChatIds.length && <p>{t("另有 {0} 条交流未被概要直接引用。", number(progress.unabsorbedChatIds.length))}</p>}
    {progress.maintenance.map(job => <p key={job.id}>
      {job.status === 'blocked' ? t("后台整理未完成") : job.status === 'running' ? t("伙伴正在整理阅读笔记") : job.status === 'paused' ? t("阅读笔记整理已暂停") : t("等待整理阅读笔记")}
      {!!job.targetLabels?.length && t(" · 待更新：{0}", job.targetLabels.map(target=>titleFor(target.kind,target.key)).join('、'))}
      {job.reason && '：' + readableError(job.reason)}
    </p>)}
  </section>;
}

function SessionArchives({client,snapshot,onAction}:{client:WorkbenchClient;snapshot:WorkbenchSnapshot;onAction:(action:()=>Promise<unknown>)=>void}){
  const [exporting,setExporting]=useState(''),active=snapshot.sessions.filter(session=>!session.archivedAt),archived=snapshot.sessions.filter(session=>session.archivedAt),historical=snapshot.sources.filter(source=>source.historical);
  const exportFile=(id:string,load:()=>Promise<WorkbenchExportFile>)=>onAction(async()=>{setExporting(id);try{await downloadJSON(load);}finally{setExporting('');}});
  return <><p className="form-hint">{t("每份存档分别保存阅读位置、伙伴的理解和聊天记录。归档后可在下方导出备份。")}</p><div className="archive-actions"><button className="btn btn-outline" onClick={()=>onAction(()=>client.createSession(snapshot.mode))}><Icon name="plus" size={15}/>{snapshot.mode === 'live' ? t("新建阅读存档") : t("新建演示存档")}</button><button className="btn btn-small" disabled={snapshot.busyAction||!active.some(session=>session.id!==snapshot.sessionId)} onClick={()=>onAction(()=>client.archiveOtherSessions())}>{t("归档其它存档")}</button></div>
  {active.map(session=><div className="archive-session-row" key={session.id}><button className={`book-item${session.id===snapshot.sessionId?' selected':''}`} onClick={()=>onAction(()=>client.openSession(session.id))}><Icon name="history" size={17}/><div><strong>{session.title}</strong><small>{new Date(session.createdAt).toLocaleString(locale())} · {session.mode==='live'?t("AI 伴读"):t("界面演示")}{session.id===snapshot.sessionId?t(" · 当前"):''}</small></div></button>{session.id!==snapshot.sessionId&&<button className="btn btn-small" disabled={snapshot.busyAction} onClick={()=>onAction(()=>client.archiveSession(session.id))}>{t("归档")}</button>}</div>)}
  <details className="archive-history" onToggle={event=>{if(event.currentTarget.open&&!snapshot.historicalSourcesLoaded)onAction(()=>client.loadHistoricalSources());}}><summary>{t("已归档的存档（{0}）", archived.length)}</summary><p className="form-hint">{t("这里可以查看归档日期和导出备份。归档的资料不会用于当前伴读。")}</p>
  {archived.map(session=><article className="archive-record" key={session.id}><div><strong>{session.title}</strong><small>{t("建立于")}{new Date(session.createdAt).toLocaleString(locale())} · {session.mode==='live'?t("AI 伴读"):t("界面演示")}<br/>{t("归档于")}{new Date(session.archivedAt!).toLocaleString(locale())}</small></div><button className="btn btn-small" disabled={!!exporting} onClick={()=>exportFile(session.id,()=>client.exportArchivedBackup(session.id))}>{exporting===session.id?t("正在导出…"):t("导出归档备份")}</button></article>)}
  {!snapshot.historicalSourcesLoaded?<p>{t("正在读取以前的阅读记录…")}</p>:historical.length>0&&<><h3>{t("历史示例资料")}</h3>{historical.map(source=><article className="archive-record" key={source.id}><div><strong>{source.title}</strong><small>{source.description??(source.readThrough?t("上次读到第 {0} 章",source.readThrough):t("历史共读资料"))}</small></div><button className="btn btn-small" disabled={source.available===false||!!exporting} onClick={()=>exportFile(source.id,()=>client.exportHistoricalSource(source.id))}>{exporting===source.id?t("正在导出…"):t("导出历史资料")}</button></article>)}</>}
  </details></>;
}

function DetailPanel({ client, snapshot, tab, onTab, onClose, onAction, onExport, onSettings }: { client: WorkbenchClient; snapshot: WorkbenchSnapshot; tab: DetailTab; onTab: (tab: DetailTab) => void; onClose: () => void; onAction: (action: () => Promise<unknown>) => void; onExport: (backup: boolean) => void; onSettings: () => void }) {
  const usage = snapshot.app.state.usage;
  const budget = snapshot.budget ?? usageTokens(usage);
  const limit = snapshot.budget?.tokenLimit ?? snapshot.settings.tokenLimit;
  const unknown = usage.filter(item => item.status === 'unknown').length;
  const tabs: { value: DetailTab; label: string }[] = [{ value: 'understanding', get label(){return t("伙伴理解");} }, { value: 'process', get label(){return t("处理详情");} }, { value: 'budget', get label(){return t("用量与上限");} }, { value: 'sessions', get label(){return t("阅读存档");} }];
  return <Drawer title={t("阅读记录")} onClose={onClose} tabs={<nav className="drawer-tabs" aria-label={t("记录内容")}>{tabs.map(item => <button key={item.value} className={tab === item.value ? 'selected' : ''} onClick={() => onTab(item.value)}>{item.label}</button>)}</nav>} footer={<><button className="btn btn-small" onClick={() => onExport(true)}><Icon name="export" size={14} />{t("导出完整备份")}</button><button className="btn btn-primary btn-small" onClick={() => onExport(false)}><Icon name="export" size={14} />{t("导出阅读记录")}</button></>}>
    {tab === 'understanding' && <><PublishedViewPanel snapshot={snapshot} /><UnderstandingPanel client={client} snapshot={snapshot} /></>}
    {tab === 'process' && <><ActivityPanel app={snapshot.app} bookId={snapshot.book?.id} following={snapshot.following} detail actionBusy={snapshot.busyAction||!!snapshot.bulkPreparation?.blocked} onRecovery={decision=>onAction(()=>performRecovery(client,decision))} onMaintenanceAction={(jobId,action)=>action==="dismiss"?client.dismissMaintenance(jobId):client.restoreMaintenance(jobId)} />{!!snapshot.app.readingFlow?.deferredExpressions && <div className="callout"><strong>{t("伙伴有想法还没分享")}</strong><p>{t("已有 {0} 条想法写好。伙伴会按你的阅读进度决定是否分享，过时或超出允许范围的内容不会发出。", number(snapshot.app.readingFlow.deferredExpressions))}</p></div>}<ProcessEvents snapshot={snapshot} client={client} /></>}
    {tab === 'budget' && <>
      {snapshot.mode === 'offline' && <p className="callout">{t("演示回复不会产生新的模型费用。导入的历史用量仍会显示。")}</p>}
      <div className="detail-stat-grid">
        <div className="detail-stat"><strong>{number(budget.actualTokens)}</strong><span>{t("已确认用量（token）")}</span></div>
        <div className="detail-stat"><strong>{number(budget.reservedTokens)}</strong><span>{t("暂占额度（token）")}</span></div>
      </div>
      <h3>{limit === Number.MAX_SAFE_INTEGER ? t("未设置用量上限") : t("累计用量上限：{0} token", number(limit))}</h3>
      {limit !== Number.MAX_SAFE_INTEGER && <>
        <div className="budget-bar"><span style={{width: `${limit ? Math.min(100, budget.tokens / limit * 100) : budget.tokens ? 100 : 0}%`}}/></div>
        <p>{budget.tokens > limit ? t("已超出上限 {0} token", number(budget.tokens - limit)) : t("剩余额度：{0} token", number(limit - budget.tokens))}</p>
      </>}
      <p className="form-hint">{t("token 是模型读写文字的计量单位。尚未结算的用量会暂占额度，实际费用以服务商账单为准。")}</p>
      <p>{t("本存档共有 {0} 条模型使用记录。", number(usage.length))}{!!unknown && t("其中 {0} 条的最终用量尚未确认。", number(unknown))}</p>
      <details className="exact-range"><summary>{t("后台整理使用的模型")}</summary>
        <p>{snapshot.settings.model || t("尚未选择模型")} · {t("思考强度：{0}", modelEffortLabel(snapshot.settings.effort))}<br/>
          {snapshot.settings.baseUrl || t("尚未设置服务地址")}<br/>{t("每次最多生成 {0} token", number(snapshot.settings.maxOutput))}</p>
      </details>
      <button className="btn btn-outline" onClick={onSettings}><Icon name="settings" size={15}/>{t("调整模型设置")}</button>
    </>}
    {tab === 'sessions' && <SessionArchives client={client} snapshot={snapshot} onAction={onAction} /> }
  </Drawer>;
}
