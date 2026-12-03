import { bookLength, bookTextSlice, chapterContentStart, covers, hasBookText, mergeRanges } from './books.ts';
import { detectBookStructure } from './book-structure.ts';
import { assertReadable, readableRanges } from './context.ts';
import { originalParagraphs } from './original-paragraphs.ts';
import { loadOriginalRanges, rangeOriginal } from './originals.ts';
import { ReadingSources } from './reading-sources.ts';
import { hashText } from './text-hash.ts';
import type { Book, Chapter, ModelTool, Range, Store } from './types.ts';

type ChapterSelector = number | string;
type ChapterReference = { id: string; title: string; kind?: Chapter['kind']; path?: string[] };
type Section = { chapter: Chapter; reference: ChapterReference; through: number };
type Paragraph = Range & { number?: number; incomplete?: true };
type ChapterParagraphs = { start: number; paragraphs: Paragraph[] };
type PassagePosition = { chapter: ChapterReference; paragraph?: number; kind: 'chapter' | 'paragraph' | 'heading' | 'separator' | 'quote'; complete: boolean };
type PassageSpan = PassagePosition & { range: Range };
export type BookPassage = PassagePosition & { sourceId: string; text: string };
type PassageIndexEntry = [sourceId: string, paragraphOrKind: number | PassagePosition['kind'], length: number, partial?: true];
type ContinuousBookText = { chapter: ChapterReference; sourceIndex: PassageIndexEntry[]; text: string };

/** The reader sees the prose in its original order. The separate index lets a
 * paragraph comment cite the exact registered passage without repeating it. */
export function continuousBookText(passages: readonly BookPassage[], sources: ReadingSources): ContinuousBookText[] {
  const blocks: ContinuousBookText[] = [];
  let previousEnd: number | undefined;
  for (const passage of passages) {
    const span = sources.passages.get(passage.sourceId)!.evidence;
    let block = blocks.at(-1);
    if (!block || block.chapter.id !== passage.chapter.id || previousEnd !== span.start) {
      block = { chapter: passage.chapter, sourceIndex: [], text: '' };
      blocks.push(block);
    }
    block.text += passage.text;
    const entry: PassageIndexEntry = [passage.sourceId, passage.paragraph ?? passage.kind, passage.text.length];
    if (!passage.complete) entry.push(true);
    block.sourceIndex.push(entry);
    previousEnd = span.end;
  }
  return blocks;
}

/** Resolve a compact index against the exact body on the supplier wire. */
export function indexedBookPassages(body: string, index: unknown[]) {
  const result: {sourceId: string; text: string; complete: boolean}[] = [];
  let position = 0;
  for (const row of index) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !/^p[1-9]\d*$/.test(row[0]) || !Number.isSafeInteger(row[2]) || row[2] < 1) return [];
    const end = position + row[2];
    if (end > body.length) return [];
    result.push({sourceId: row[0], text: body.slice(position, end), complete: row[3] !== true});
    position = end;
  }
  return position === body.length ? result : [];
}
type BookReadingOptions = { allowed?: readonly Range[]; extra?: Range[] };

const chapterSelector = { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', minLength: 1 }] };
const cursorSchema = { type: 'string', description: '上一页返回的nextCursor，原样传回。' };
export const bookReadingTools = [
  {
    name: 'read_book',
    description: '按章名、章号或返回的章节编号读取原文。可读连续章节，也可按段号回看上下段。省略chapter时列出本次许可内的章节目录。整章较长时可续页。连续正文的sourceIndex按原顺序列出出处编号、段号或段类、长度；引用对应的p编号。单段也可直接返回sourceId。',
    parameters: { type: 'object', properties: {
      chapter: chapterSelector, throughChapter: chapterSelector, paragraph: { type: 'integer', minimum: 1 },
      surrounding: { type: 'integer', minimum: 0, description:'目标段前后想回看的段数。返回范围受本章、已获准正文及本次分页限制。' }, cursor: cursorSchema,
    }, additionalProperties: false },
  },
  {
    name: 'find_book_quote',
    description: '在本次许可内查找逐字原句，可限定章节。逐项返回原句、位置及可引用sourceId。根据返回的章节编号及段号继续回看。',
    parameters: { type: 'object', properties: { quote: { type: 'string', minLength: 1, maxLength: 1000 }, chapter: chapterSelector, cursor: cursorSchema }, required: ['quote'], additionalProperties: false },
  },
] satisfies ModelTool[];

const pageChars = 12000;
const pagePassages = 72;
const localChunk = 65536;
// Keep only coordinates, tied to the exact immutable version and chapter
// object. A long chapter is indexed once across pages of the same edition.
const paragraphIndexes = new WeakMap<Chapter, { bookId: string; version: string; index: ChapterParagraphs }>();

function existingParagraphIndex(book: Book, chapter: Chapter): ChapterParagraphs | undefined {
  const stored = paragraphIndexes.get(chapter);
  if (stored?.bookId === book.id && stored.version === book.version) return stored.index;
}

function saveParagraphIndex(book: Book, chapter: Chapter, index: ChapterParagraphs): ChapterParagraphs {
  paragraphIndexes.set(chapter, { bookId: book.id, version: book.version, index });
  return index;
}

function sectionsOf(book: Book): Section[] {
  const entries = book.directory?.version === book.version && book.directory.entries.length ? book.directory.entries : book.chapters;
  const chapters = entries.length || !bookLength(book) ? entries : [{ index: 0, title: '正文', kind: 'body' as const, start: 0, end: bookLength(book) }];
  const byIndex = new Map<number, Section>();
  const sections: Section[] = [];
  const open: Section[] = [];
  for (const chapter of chapters) {
    const parent = chapter.parentIndex === undefined ? undefined : byIndex.get(chapter.parentIndex);
    while (open.length && open.at(-1) !== parent) open.pop();
    const path = parent ? [...parent.reference.path ?? [], parent.reference.title] : undefined;
    const section = { chapter, reference: { id: 'ch' + (chapter.index + 1), title: chapter.title, kind: chapter.kind, ...(path ? { path } : {}) }, through: sections.length };
    for (const ancestor of open) ancestor.through = sections.length;
    sections.push(section);
    byIndex.set(chapter.index, section);
    open.push(section);
  }
  return sections;
}

/** A saved page end is exclusive. At a paragraph separator report the last
 * visible paragraph. Only an indexed full chapter can supply a total. */
export function bookReadingLocation(book: Book, end: number) {
  const section = sectionsOf(book).find(({ chapter }) => chapter.start < end && end <= chapter.end);
  if (!section) return;
  const paragraphs = existingParagraphIndex(book, section.chapter)?.paragraphs;
  let last: Paragraph | undefined;
  for (const paragraph of paragraphs ?? []) {
    if (paragraph.start >= end) break;
    last = paragraph;
  }
  return { chapter: section.reference.title, ...(last?.number ? { paragraph: last.number } : {}),
    ...(paragraphs?.length ? { paragraphCount: paragraphs.length } : {}) };
}

function intersection(left: Range, right: Range): Range | undefined {
  const start = Math.max(left.start, right.start), end = Math.min(left.end, right.end);
  return start < end ? { start, end } : undefined;
}

/** Group only physically consecutive complete sections; keep partial sections separate. */
export function bookReadingScope(book: Book, ranges: readonly Range[]) {
  const complete: { chapter: ChapterReference; throughChapter?: ChapterReference }[] = [];
  const partial: ChapterReference[] = [];
  const spans = mergeRanges(ranges);
  let previous = -2, rangeIndex = 0;
  sectionsOf(book).forEach(({ chapter, reference }, index) => {
    while (spans[rangeIndex] && spans[rangeIndex].end <= chapter.start) rangeIndex++;
    const range = spans[rangeIndex];
    if (!range || !intersection(chapter, range)) return;
    if (range.start <= chapter.start && range.end >= chapter.end) {
      if (index === previous + 1) complete.at(-1)!.throughChapter = reference;
      else complete.push({ chapter: reference });
      previous = index;
    } else partial.push(reference);
  });
  return { complete, partial };
}

function chaptersMatching(sections: Section[], selector: ChapterSelector): Section[] {
  if (typeof selector === 'string') {
    const key = selector.normalize('NFKC').trim().toLowerCase();
    const id = sections.find(section => section.reference.id === key);
    if (id) return [id];
    const title = sections.filter(section => section.chapter.title.normalize('NFKC').trim().toLowerCase() === key);
    if (title.length) return title;
    const heading = detectBookStructure('', key).candidates[0];
    if (heading?.number === undefined) return [];
    return sections.filter(({ chapter }) => {
      const parsed = detectBookStructure('', chapter.title).candidates[0];
      return parsed?.kind === heading.kind && parsed.number === heading.number;
    });
  }
  return sections.filter(({ chapter }) => {
    const parsed = detectBookStructure('', chapter.title).candidates[0];
    return (chapter.kind ?? parsed?.kind) === 'chapter' && parsed?.number === selector;
  });
}

function permittedSections(sections: Section[], allowed: Range[]): Set<Section> {
  return new Set(sections.filter(({ chapter, through }) => allowed.some(range => intersection({ start: chapter.start, end: sections[through].chapter.end }, range))));
}

function bodyStart(book: Book, chapter: Chapter): number {
  return Math.min(chapter.end, chapterContentStart(book, chapter));
}

function* spansInSection(section: Section, start: number, paragraphs: readonly Paragraph[], requested: Range): Generator<PassageSpan> {
  const emit = (range: Range, kind: PassagePosition['kind'], number?: number, incomplete?: boolean): PassageSpan | undefined => {
    const available = intersection(range, requested);
    if (!available) return;
    return { chapter: section.reference, kind, ...(number !== undefined ? { paragraph: number } : {}), complete: !incomplete && available.start === range.start && available.end === range.end, range: available };
  };
  const heading = emit({ start: section.chapter.start, end: start }, 'heading');
  if (heading) yield heading;
  let at = start;
  for (const paragraph of paragraphs) {
    if (paragraph.start >= requested.end && at >= requested.end) return;
    const between = emit({ start: at, end: paragraph.start }, 'separator');
    if (between) yield between;
    const body = emit(paragraph, 'paragraph', paragraph.number, paragraph.incomplete);
    if (body) yield body;
    at = paragraph.end;
  }
  const trailing = emit({ start: at, end: section.chapter.end }, 'separator');
  if (trailing) yield trailing;
}

function makePassage(book: Book, sources: ReadingSources, { range, ...position }: PassageSpan, extra: Range[]): { passage: BookPassage; range: Range } | undefined {
  const raw = bookTextSlice(book, range.start, range.end);
  // A partial permission boundary or output page can fall inside a surrogate pair.
  const startSkip = /^[\uDC00-\uDFFF]/u.test(raw) ? 1 : 0;
  const text = raw.slice(startSkip).replace(/[\uD800-\uDBFF]$/u, '');
  if (!text) return;
  const actual = { start: range.start + startSkip, end: range.start + startSkip + text.length };
  return { range: actual, passage: { ...position, complete: position.complete && text.length === raw.length, sourceId: sources.register(book, actual, text, extra), text } };
}

/** First request packets can name paragraphs even when the actual task holds
 * only a local lease. Missing context leaves an edge partial and its ordinal
 * unspecified. The read tools can later resolve it from the chapter itself. */
export function renderBookRanges(book: Book, sources: ReadingSources, ranges: readonly Range[], extra: Range[] = [], granularity: 'paragraph' | 'chapter' = 'paragraph'): BookPassage[] {
  const resident = hasBookText(book) ? [{ start: 0, end: bookLength(book) }] : mergeRanges(book.residentRanges ?? []);
  const output: BookPassage[] = [];
  const sections = sectionsOf(book);
  for (const range of mergeRanges(ranges)) {
    assertReadable(book, range, extra);
    for (const section of sections) {
      const requested = intersection(range, section.chapter);
      if (!requested) continue;
      const context = resident.find(part => part.start <= requested.start && part.end >= requested.end);
      if (!context) throw Error('首包正文范围尚未载入');
      if (granularity === 'chapter') {
        const span: PassageSpan = { chapter: section.reference, kind: 'chapter', range: requested,
          complete: requested.start === section.chapter.start && requested.end === section.chapter.end };
        const visible = makePassage(book, sources, span, extra);
        if (visible) output.push(visible.passage);
        continue;
      }
      let index = existingParagraphIndex(book, section.chapter);
      if (!index) {
        const start = bodyStart(book, section.chapter);
        const from = Math.max(start, context.start), end = Math.min(section.chapter.end, context.end);
        const text = from < end ? bookTextSlice(book, from, end) : '';
        const parts = originalParagraphs(text, from);
        const paragraphs: Paragraph[] = parts.map((part, ordinal) => {
          const beginsInside = from > start && part.start === from;
          const endsInside = ordinal === parts.length - 1 && end < section.chapter.end && !/[\r\n][^\S\r\n]*$/u.test(text);
          return { start: part.start, end: part.end, ...(from === start ? { number: ordinal + 1 } : {}), ...(beginsInside || endsInside ? { incomplete: true } : {}) };
        });
        index = { start, paragraphs };
        if (context.start <= section.chapter.start && end === section.chapter.end) saveParagraphIndex(book, section.chapter, index);
      }
      for (const span of spansInSection(section, index.start, index.paragraphs, requested)) {
        const visible = makePassage(book, sources, span, extra);
        if (visible) output.push(visible.passage);
      }
    }
  }
  return output;
}

async function checkedSlice(store: Store, book: Book, range: Range): Promise<string> {
  const source = hasBookText(book) || covers(book.residentRanges ?? [], range) ? book : await rangeOriginal(store, book, [range]);
  return bookTextSlice(source, range.start, range.end);
}

/** A selected sentence stays the comment's anchor, but its containing paragraph
 * is available for understanding. Stop at the actual permission and chapter.
 * Bound the initial supply in unbroken text; read_book can continue it. */
export async function quotationContext(store:Store, book:Book, anchor:Range):Promise<Range>{
  const permission=book.known.find(range=>covers([range],anchor));
  if(!permission)return anchor;
  const first=book.chapters.find(chapter=>chapter.start<=anchor.start&&anchor.start<chapter.end);
  const last=book.chapters.find(chapter=>chapter.start<anchor.end&&anchor.end<=chapter.end);
  const padding=Math.max(0,Math.floor((pageChars-(anchor.end-anchor.start))/2));
  const start=Math.max(permission.start,first?.start??permission.start,anchor.start-padding);
  const end=Math.min(permission.end,last?.end??permission.end,anchor.end+padding);
  const left=start<anchor.start?await checkedSlice(store,book,{start,end:anchor.start}):'';
  const right=anchor.end<end?await checkedSlice(store,book,{start:anchor.end,end}):'';
  const lineEnd=right.search(/[\r\n]/u);
  return {start:start+Math.max(left.lastIndexOf('\n'),left.lastIndexOf('\r'))+1,end:lineEnd<0?end:anchor.end+lineEnd};
}

async function chapterParagraphs(store: Store, book: Book, chapter: Chapter): Promise<ChapterParagraphs> {
  const existing = existingParagraphIndex(book, chapter);
  if (existing) return existing;
  // Read the first header line when an older directory did not retain its body start.
  const prefix = { start: chapter.start, end: Math.min(chapter.end, chapter.start + 1024) };
  const carrier = chapter.contentStart !== undefined || hasBookText(book) || covers(book.residentRanges ?? [], prefix)
    ? book : await rangeOriginal(store, book, [prefix]);
  const start = bodyStart(carrier, chapter);
  const paragraphs: Paragraph[] = [];
  let lineStart = start, lineEnd = start;
  const finishLine = () => { if (lineEnd > lineStart) paragraphs.push({ start: lineStart, end: lineEnd, number: paragraphs.length + 1 }); };
  for (let at = start; at < chapter.end;) {
    const end = Math.min(chapter.end, at + localChunk);
    const raw = await checkedSlice(store, book, { start: at, end });
    for (const match of raw.matchAll(/[^\r\n]+|[\r\n]+/gu)) {
      const offset = at + match.index!, text = match[0];
      if (text[0] === '\r' || text[0] === '\n') {
        finishLine();
        lineStart = lineEnd = offset + text.length;
      } else {
        const trimmed = text.trimEnd();
        if (trimmed) lineEnd = offset + trimmed.length;
      }
    }
    at = end;
  }
  finishLine();
  return saveParagraphIndex(book, chapter, { start, paragraphs });
}

type ReadingInput = { chapter?: ChapterSelector; throughChapter?: ChapterSelector; paragraph?: number; surrounding?: number; quote?: string; cursor?: string };
function readInput(name: string, raw: unknown): ReadingInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('请填写章节、段落或原句');
  const keys = name === 'read_book' ? ['chapter', 'throughChapter', 'paragraph', 'surrounding', 'cursor'] : ['chapter', 'quote', 'cursor'];
  if (Object.keys(raw).some(key => !keys.includes(key))) throw Error('书籍工具只接受章节、段落、原句与续页编号');
  const value = raw as ReadingInput;
  const validChapter = (selector: unknown) => typeof selector === 'string' && !!selector.trim() && selector.length <= 240 || typeof selector === 'number' && Number.isSafeInteger(selector) && selector >= 0;
  if ([value.chapter, value.throughChapter].some(selector => selector !== undefined && !validChapter(selector))) throw Error('章节须使用章名、章号或目录编号');
  if (value.throughChapter !== undefined && (value.chapter === undefined || value.paragraph !== undefined)) throw Error('连续章节须给出起止章，段落须在单章内选择');
  if (value.paragraph !== undefined && (value.chapter === undefined || !Number.isSafeInteger(value.paragraph) || value.paragraph < 1)) throw Error('请在指定章节内填写正整数段号');
  if (value.surrounding !== undefined && (value.paragraph === undefined || !Number.isSafeInteger(value.surrounding) || value.surrounding < 0)) throw Error('请指定目标段及非负整数的上下段数量');
  if (name === 'find_book_quote' && (typeof value.quote !== 'string' || !value.quote.trim() || value.quote.length > 1000)) throw Error('请填写1到1000字的逐字原句');
  if (value.cursor !== undefined && (typeof value.cursor !== 'string' || !value.cursor || value.cursor.length > 180)) throw Error('请使用结果给出的续页编号');
  return value;
}

function cursorAt(cursor: string | undefined, fence: string): number {
  if (cursor === undefined) return 0;
  try {
    const [binding, content, ...rest] = atob(cursor).split(':');
    const at = Number(content);
    if (binding === fence && !rest.length && /^(0|[1-9]\d*)$/u.test(content) && Number.isSafeInteger(at)) return at;
  } catch { /* Invalid cursor. */ }
  throw Error('原文版本、读法或许可已变化，请从当前章节重新读取');
}

function nextCursor(fence: string, at: number): string { return btoa(fence + ':' + at); }

async function findQuotes(store: Store, book: Book, allowed: Range[], quote: string, offset: number): Promise<Range[]> {
  const hits: Range[] = [];
  for (const range of allowed) for (let start = Math.max(range.start, offset); start < range.end; start += localChunk) {
    const through = Math.min(range.end, start + localChunk);
    const text = await checkedSlice(store, book, { start, end: Math.min(range.end, through + quote.length - 1) });
    for (let at = text.indexOf(quote); at >= 0 && start + at < through; at = text.indexOf(quote, at + 1)) {
      hits.push({ start: start + at, end: start + at + quote.length });
      if (hits.length === 13) return hits;
    }
  }
  return hits;
}

/** The host binds book/version and permission. The returned ranges belong to
 * this tool event; actual model exposure is certified from the frozen input. */
export async function executeBookReadingTool(store: Store, book: Book, sources: ReadingSources, name: string, raw: unknown, options: BookReadingOptions = {}) {
  if (name !== 'read_book' && name !== 'find_book_quote') throw Error('未知书籍工具');
  const input = readInput(name, raw);
  const extra = options.extra ?? [];
  const limit = { start: 0, end: bookLength(book) };
  const authority = readableRanges(book, extra).flatMap(range => intersection(range, limit) ?? []);
  const allowed = options.allowed === undefined ? authority : mergeRanges(options.allowed).flatMap(wanted => authority.flatMap(range => intersection(wanted, range) ?? []));
  const sections = sectionsOf(book), permitted = permittedSections(sections, allowed);
  const selectors = [input.chapter, input.throughChapter].filter((selector): selector is ChapterSelector => selector !== undefined);
  const matching = selectors.map(selector => chaptersMatching(sections, selector));
  for (const matches of matching) {
    if (matches.length > 1) return { result: { status: 'ambiguous', chapters: matches.filter(section => permitted.has(section)).map(section => section.reference) }, ranges: [] };
    if (!matches.length || !permitted.has(matches[0])) return { result: { status: 'unavailable', chapters: [] }, ranges: [] };
  }
  const first = matching[0]?.[0], last = matching[1]?.[0] ?? first;
  const firstIndex = first ? sections.indexOf(first) : 0;
  if (last && sections.indexOf(last) < firstIndex) throw Error('结束章须在起始章之后');
  const selected = first && last ? sections.slice(firstIndex, last.through + 1) : sections;
  const { cursor, ...request } = input;
  const fence = await hashText(JSON.stringify([book.id, book.version, name, request, allowed, selected.map(({ chapter, through }) => [chapter.index, chapter.start, chapter.end, chapter.contentStart, chapter.title, through])]));
  const offset = cursorAt(cursor, fence);
  if (name === 'read_book' && !first) {
    const chapters = sections.filter(section => permitted.has(section));
    const page = chapters.slice(offset, offset + 48), next = offset + page.length;
    return { result: { status: 'catalog', chapters: page.map(section => section.reference), ...(next < chapters.length ? { nextCursor: nextCursor(fence, next) } : {}) }, ranges: [] };
  }
  let wanted: Range = first && last ? { start: first.chapter.start, end: sections[last.through].chapter.end } : limit;
  const indexes = new Map<Section, Awaited<ReturnType<typeof chapterParagraphs>>>();
  const indexSection = async (section: Section) => {
    if (!indexes.has(section)) indexes.set(section, await chapterParagraphs(store, book, section.chapter));
    return indexes.get(section)!;
  };
  if (first && input.paragraph !== undefined) {
    const { paragraphs } = await indexSection(first);
    if (!paragraphs[input.paragraph - 1]) return { result: { status: 'unavailable', chapters: [first.reference] }, ranges: [] };
    const around = Math.min(input.surrounding ?? 0,paragraphs.length);
    wanted = { start: paragraphs[Math.max(0, input.paragraph - around - 1)].start, end: paragraphs[Math.min(paragraphs.length, input.paragraph + around) - 1].end };
  }
  const available = allowed.flatMap(range => intersection(wanted, range) ?? []);
  const permission = covers(available, wanted) ? 'full' : available.length ? 'partial' : 'none';
  const spans: PassageSpan[] = [];
  let next: number | undefined;
  if (input.quote !== undefined) {
    const found = await findQuotes(store, book, available, input.quote, offset);
    if (found.length > 12) next = found[11].start + 1;
    for (const range of found.slice(0, 12)) {
      const section = selected.find(({ chapter }) => chapter.start <= range.start && chapter.end > range.start)!;
      const { paragraphs } = await indexSection(section);
      const paragraph = paragraphs.find(part => part.start <= range.start && part.end >= range.end)?.number;
      spans.push({ chapter: section.reference, ...(paragraph !== undefined ? { paragraph } : {}), kind: 'quote', complete: true, range });
    }
  } else {
    let remaining = pageChars;
    let passageCount = 0;
    page: for (const section of selected) {
      const chunks = available.flatMap(range => intersection({ start: Math.max(offset, section.chapter.start), end: section.chapter.end }, range) ?? []);
      if (!chunks.length) continue;
      const { start, paragraphs } = await indexSection(section);
      for (const chunk of chunks) for (const span of spansInSection(section, start, paragraphs, chunk)) {
        // Preserve the separator's exact text and source ID. A line ending on a
        // returned paragraph is part of that paragraph for pagination purposes.
        const previous = spans.at(-1);
        const trailingSeparator = span.kind === 'separator' && previous?.kind === 'paragraph'
          && previous.range.end === span.range.start && previous.chapter.id === span.chapter.id;
        if ((!trailingSeparator && passageCount >= pagePassages) || remaining < 2) { next = span.range.start; break page; }
        if (!trailingSeparator) passageCount++;
        const end = Math.min(span.range.end, span.range.start + remaining);
        if (end < span.range.end) {
          const lookback = Math.max(span.range.start, end - 512);
          const edge = await checkedSlice(store, book, { start: lookback, end: end + 1 });
          const sentence = span.kind === 'paragraph' && remaining > 1024
            ? [...edge.slice(0, -1).matchAll(/[。！？!?][”’"'」』）)]*/gu)].at(-1)
            : undefined;
          next = sentence ? lookback + sentence.index! + sentence[0].length
            : /[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(edge) ? end - 1 : end;
          spans.push({ ...span, complete: false, range: { start: span.range.start, end: next } });
          break page;
        }
        spans.push(span);
        remaining -= span.range.end - span.range.start;
      }
    }
  }
  await loadOriginalRanges(store, book, spans.map(span => span.range));
  const parts = spans.flatMap(span => makePassage(book, sources, span, extra) ?? []);
  const ranges = mergeRanges(parts.map(part => part.range));
  return { result: { status: 'ok', permission, ...(name === 'read_book' ? { complete: covers(ranges, wanted) } : {}), passages: parts.map(part => part.passage), ...(next === undefined ? {} : { nextCursor: nextCursor(fence, next) }) }, ranges };
}
