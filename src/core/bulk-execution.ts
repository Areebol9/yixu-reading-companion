import {id,mergeRanges,subtractRanges} from './books.ts';
import {bulkRanges,bulkStage,bulkInputCapacity,reusableBulkRanges,planBulkOriginal,BulkSubmissionError,bulkPublicReason,assertBulkLayout,assertBulkDocumentsSaved,bulkMaterialDocument,bulkMaterialMessages} from './bulk-preparation.ts';
import {conservativeRequestTokens,BudgetError} from './model.ts';
import {ModelRequestError} from './errors.ts';
import type {Book,BulkPreparation,BulkPreparationStage,Memory,Service,State} from './types.ts';
import type {BulkPreparationInput} from './bulk-preparation.ts';

export type BulkExecutionPort={
  state():State;
  edit(jobId:string,update:(job:BulkPreparation,state:State)=>void):Promise<void>;
  create(job:BulkPreparation):Promise<void>;
  quiesce(bookId:string):Promise<void>;
  original<T>(bookId:string,work:(book:Book)=>T):Promise<T>;
  documents(ids:string[]):Promise<Memory[]>;
  run(jobId:string,stageId:string,kind:'reading'|'synthesis'):Promise<void>;
  /** Reconcile original receipts/commits only. Never starts a model request. */
  reconcile?(jobId:string,stageId:string,kind:'reading'|'synthesis'):Promise<'saved'|'ready'|'waiting'>;
  classifyFailure?(error:unknown,jobId:string,stageId?:string):'local'|'unknown'|'global';
  index(bookId:string):Promise<void>;
  changed():void;
};

/** One live owner for each persisted job. UI commands never await this owner.
 * There is no reading-session state, page tracking or separate budget here. */
export class BulkExecution{
  private readonly workers=new Map<string,Promise<void>>();
  constructor(private readonly port:BulkExecutionPort){}
  get idle():boolean{return!this.workers.size;}
  get running():boolean{return!!this.workers.size;}
  hasOwner(jobId:string):boolean{return this.workers.has(jobId);}
  private job(jobId:string):BulkPreparation{const job=this.port.state().bulkPreparations?.find(job=>job.id===jobId);if(!job)throw Error('前文准备任务不存在');return job;}
  private service():Service{const state=this.port.state(),service=state.settings.services.find(service=>service.id===state.settings.serviceId&&service.enabled);if(!service)throw Error('请先配置并启用后台处理模型');bulkInputCapacity(service);return structuredClone(service);}
  async start(bookId:string,input:BulkPreparationInput):Promise<{jobId:string}>{
    const state=this.port.state(),book=state.books.find(book=>book.id===bookId);if(!book)throw Error('未找到这本书');
    if((state.bulkPreparations??[]).some(job=>job.bookId===bookId&&job.status!=='complete'))throw Error('这本书已有未完成的前文准备，请从原进度继续');
    this.service();const ranges=bulkRanges(book,input?.ranges),concurrency=input.concurrency??2;
    if(!Number.isSafeInteger(concurrency)||concurrency<1)throw Error('并行处理数量须为正整数');
    if(this.workers.size)throw Error('已有前文工程正在处理，请先暂停并收妥结果');
    const job:BulkPreparation={id:id(),bookId,version:book.version,partnerId:state.partnerId,createdAt:Date.now(),updatedAt:Date.now(),ranges,reusedRanges:reusableBulkRanges(state,book,ranges),concurrency,status:'queued',phase:'settling',reason:'正在收妥原有伴读请求，再处理所选前文',batches:[],synthesis:[],usageIds:[],priorMemoryIds:state.memories.filter(memory=>memory.bookId===bookId&&memory.scope==='book'&&!memory.replacedBy&&!memory.invalidatedBy&&!memory.forgotten).map(memory=>memory.id)};
    await this.port.create(job);this.schedule(job.id);return{jobId:job.id};
  }
  async pause(jobId:string):Promise<void>{
    if(this.job(jobId).status==='complete')return;
    await this.port.edit(jobId,job=>{job.status=this.workers.has(jobId)?'pausing':'paused';job.reason=this.workers.has(jobId)?'已停止新派发，正在收好已发结果':'已暂停，已收原答与文档保留';});
  }
  async resume(jobId:string):Promise<{jobId:string}>{
    const job=this.job(jobId);if(job.status==='complete')return{jobId};
    if(this.workers.has(jobId)){if(job.status==='pausing')throw Error('正在收好已发请求，请保存完成后继续');return{jobId};}
    if(this.workers.size)throw Error('已有前文工程正在处理，请先暂停并收妥结果');
    const book=this.port.state().books.find(book=>book.id===job.bookId);if(book?.version!==job.version)throw Error('原文版本已变化，请先核对受影响范围，原任务与文档保留');
    this.service();await this.port.edit(jobId,job=>{if(job.lastFailure)(job.failureHistory??=[]).push(job.lastFailure);delete job.lastFailure;job.status='queued';job.phase='settling';job.reason='沿原任务继续，正在核对已收结果';});this.schedule(jobId);return{jobId};
  }
  async settle():Promise<void>{for(const jobId of this.workers.keys())await this.pause(jobId);await Promise.allSettled(this.workers.values());}
  private failureKind(error:unknown,jobId:string,stageId?:string):'local'|'unknown'|'global'{
    if(this.port.classifyFailure)return this.port.classifyFailure(error,jobId,stageId);
    if(error instanceof BulkSubmissionError)return'local';
    if(error instanceof ModelRequestError&&error.dispatch==='unknown')return'unknown';
    return'global';
  }
  private async recordFailure(jobId:string,error:unknown,stageId?:string,kind=this.failureKind(error,jobId,stageId)):Promise<'local'|'unknown'|'global'>{
    const message=error instanceof Error?error.message:String(error),at=Date.now();
    await this.port.edit(jobId,job=>{
      const part=stageId?[...job.batches,...job.synthesis].find(stage=>stage.id===stageId):undefined;
      if(part){if(part.failure)(part.failure.events??=[]).push({at,message});else part.failure={kind,at,message};}
      if(job.lastFailure){if(job.lastFailure.message!==message)(job.failureHistory??=[]).push({at,message});}else{job.lastFailure={at,message};job.reason=error instanceof BulkSubmissionError?error.publicReason:bulkPublicReason(message);}
      if(kind==='global'&&['queued','running'].includes(job.status)){job.status=error instanceof BudgetError?'blocked':'failed';job.reason=bulkPublicReason(message);}
    });return kind;
  }
  private async finishIncomplete(jobId:string):Promise<void>{
    await this.port.edit(jobId,job=>{if(!['queued','running'].includes(job.status))return;job.status='failed';const reason=job.lastFailure?.message;job.reason=reason?(job.reason??bulkPublicReason(reason)):'仍有原请求或文档尚待核对，已存进度保留；请检查后继续。';});
  }
  private schedule(jobId:string):void{
    const work=Promise.resolve().then(()=>this.execute(jobId)).catch(async error=>{await this.recordFailure(jobId,error);await this.finishIncomplete(jobId);}).finally(async()=>{
      try{if(this.job(jobId).status==='pausing')await this.port.edit(jobId,job=>{if(job.status==='pausing'){job.status='paused';job.reason='已暂停，已发结果与费用已保存，剩余内容可继续';}});}
      finally{if(this.workers.get(jobId)===work)this.workers.delete(jobId);this.port.changed();}
    });
    this.workers.set(jobId,work);this.port.changed();void work.catch(()=>{});
  }
  private active(jobId:string):boolean{return['queued','running'].includes(this.job(jobId).status);}
  private async planSynthesis(job:BulkPreparation,prefix:BulkPreparationStage[]):Promise<BulkPreparationStage>{
    const book=this.port.state().books.find(book=>book.id===job.bookId)!;
    const selected:BulkPreparationStage[]=[],ids=new Set<string>(),primary:ReturnType<typeof bulkMaterialDocument>[]=[];
    const capacity=bulkInputCapacity(this.service());
    for(const batch of prefix){
      const newIds=[...new Set(batch.memoryIds)].filter(id=>!ids.has(id));
      let next:ReturnType<typeof bulkMaterialDocument>[];
      try{
        const documents=new Map((await this.port.documents(newIds)).map(memory=>[memory.id,memory]));
        next=newIds.map((id,index)=>{
          const memory=documents.get(id);
          if(!memory)throw Error('衔接所需的正式认识尚不能读取，已保存原任务');
          return bulkMaterialDocument(memory,'d'+(primary.length+index+1));
        });
      }catch(error){
        if(selected.length)break;
        throw error;
      }
      const ranges=mergeRanges([...selected,batch].flatMap(stage=>stage.ranges));
      const messages=bulkMaterialMessages(book,'synthesis',ranges,{documents:[...primary,...next]});
      if(conservativeRequestTokens(messages)>capacity){
        if(selected.length)break;
        throw Error('一批完整认识已超过当前衔接模型容量，请增加上下文后沿原任务继续');
      }
      newIds.forEach(id=>ids.add(id));primary.push(...next);selected.push(batch);
    }
    return bulkStage(mergeRanges(selected.flatMap(stage=>stage.ranges)),[...ids],selected.map(stage=>stage.id));
  }

  private async execute(jobId:string):Promise<void>{
    await this.port.quiesce(this.job(jobId).bookId);if(!this.active(jobId))return;
    if(!this.job(jobId).planned){
      await this.port.edit(jobId,job=>{if(['queued','running'].includes(job.status))job.phase='planning';});if(!this.active(jobId))return;
      const job=this.job(jobId),service=this.service(),ranges=subtractRanges(job.ranges,job.reusedRanges);
      const batches=await this.port.original(job.bookId,book=>{if(book.version!==job.version)throw Error('原文版本已变化，未派发新请求');return planBulkOriginal(book,ranges,service);});
      await this.port.edit(jobId,job=>{
        if(!job.planned){
          job.batches=batches.map(originalPieces=>({...bulkStage(mergeRanges(originalPieces.map(({start,end})=>({start,end})))),originalPieces}));
          job.planned=true;
          assertBulkLayout(job);
        }
        if(['queued','running'].includes(job.status)){job.status='running';job.phase='reading';job.reason='正在通读所选正文并保存认识';}
      });
    }else await this.port.edit(jobId,job=>{if(!['queued','running'].includes(job.status))return;job.status='running';job.phase=job.batches.some(stage=>stage.status!=='saved')?'reading':'synthesis';job.reason='接续尚未完成的正文与已收原答';});
    if(!this.active(jobId))return;
    assertBulkLayout(this.job(jobId));
    const waiting=new Set<string>();
    // Inspect every original unfinished call before admitting fresh batches.
    // This is a bounded local/receipt pass, not a serial model execution chain.
    if(this.port.reconcile)for(const [kind,parts]of [['reading',this.job(jobId).batches],['synthesis',this.job(jobId).synthesis]] as const){
      for(const part of parts.filter(stage=>stage.status==='running')){
        if(!this.active(jobId))return;
        try{const result=await this.port.reconcile(jobId,part.id,kind);if(result==='waiting')waiting.add(part.id);else if(result==='ready')await this.port.edit(jobId,job=>{const current=[...job.batches,...job.synthesis].find(stage=>stage.id===part.id)!;if(current.failure)(current.failureHistory??=[]).push(current.failure);delete current.failure;});}
        catch(error){waiting.add(part.id);if(await this.recordFailure(jobId,error,part.id)==='global')return;}
      }
    }
    await this.pipeline(jobId,waiting);
    const localFinish=()=>this.active(jobId)||['pausing','paused'].includes(this.job(jobId).status);
    if(!localFinish())return;
    const job=this.job(jobId);
    if(job.batches.some(stage=>stage.status!=='saved')||job.synthesis.some(stage=>stage.status!=='saved')||
      job.synthesis.reduce((count,group)=>count+(group.sourceBatchIds?.length??0),0)!==job.batches.length){
      await this.finishIncomplete(jobId);return;
    }
    assertBulkLayout(job,true);
    assertBulkDocumentsSaved(this.port.state(),job);
    await this.port.edit(jobId,job=>{job.phase='indexing';job.reason='正文与衔接已保存，正在准备本地检索';});
    await this.port.index(job.bookId);if(!localFinish())return;
    await this.port.edit(jobId,(job,state)=>{
      assertBulkLayout(job,true);
      assertBulkDocumentsSaved(state,job);
      job.indexedAt=Date.now();job.completedAt=job.indexedAt;job.status='complete';job.phase='complete';delete job.reason;
    });
  }

  private async pipeline(jobId:string,waiting:Set<string>):Promise<void>{
    type Kind='reading'|'synthesis';
    const attempted=new Set(waiting);
    const running=new Map<string,Promise<string>>();
    let synthesisPlanningFailed=false,synthesisRunning:string|undefined;
    // Share the configured channel capacity. Only the first unfinished
    // synthesis group may write, while independent readers can use other slots.
    try{
      while(true){
        while(this.active(jobId)&&running.size<this.job(jobId).concurrency){
          const job=this.job(jobId);
          let group=job.synthesis.find(stage=>stage.status!=='saved');
          let planned:BulkPreparationStage|undefined;
          if(!group&&!synthesisPlanningFailed&&!synthesisRunning){
            const consumed=job.synthesis.reduce((count,stage)=>count+(stage.sourceBatchIds?.length??0),0);
            const firstUnsaved=job.batches.findIndex((stage,index)=>index>=consumed&&stage.status!=='saved');
            const end=firstUnsaved<0?job.batches.length:firstUnsaved;
            // Group ready batches together. Release the final fragment of the
            // prefix as soon as every remaining reading batch has saved.
            if(end>consumed&&(end-consumed>=2||end===job.batches.length)){
              try{planned=await this.planSynthesis(job,job.batches.slice(consumed,end));group=planned;}
              catch(error){synthesisPlanningFailed=true;await this.recordFailure(jobId,error,undefined,'local');}
            }
          }
          const synthesis=!synthesisRunning&&group&&!attempted.has(group.id)?group:undefined;
          const reading=job.batches.find(stage=>stage.status==='running'&&!attempted.has(stage.id))??job.batches.find(stage=>stage.status==='pending'&&!attempted.has(stage.id));
          const next=synthesis??reading;
          if(!next)break;
          const kind:Kind=synthesis?'synthesis':'reading';
          let claimed=false;
          await this.port.edit(jobId,job=>{
            if(!['queued','running'].includes(job.status))return;
            if(planned&&synthesis){job.synthesis.push(planned);assertBulkLayout(job);}
            const part=(kind==='synthesis'?job.synthesis:job.batches).find(stage=>stage.id===next.id)!;
            if(part.status==='saved')return;
            part.status='running';claimed=true;
            const readingPending=job.batches.some(stage=>stage.status!=='saved');
            job.phase=readingPending?'reading':'synthesis';
            if(synthesis&&!job.lastFailure)job.reason=readingPending?'正在通读后续正文，并衔接已保存的前文':'正在衔接人物关系、持续认识和已有工程';
          });
          if(!claimed||!this.active(jobId))break;
          attempted.add(next.id);
          if(synthesis)synthesisRunning=next.id;
          const run=async()=>{
            try{
              await this.port.run(jobId,next.id,kind);
              const stage=(kind==='synthesis'?this.job(jobId).synthesis:this.job(jobId).batches).find(stage=>stage.id===next.id)!;
              if(stage.status==='saved'&&stage.failure)await this.port.edit(jobId,job=>{
                const part=(kind==='synthesis'?job.synthesis:job.batches).find(stage=>stage.id===next.id)!;
                if(part.failure)(part.failureHistory??=[]).push(part.failure);
                delete part.failure;
              });
            }catch(error){await this.recordFailure(jobId,error,next.id);}
            return next.id;
          };
          running.set(next.id,run());
        }
        if(!running.size)break;
        const completed=await Promise.race(running.values());
        running.delete(completed);
        if(synthesisRunning===completed)synthesisRunning=undefined;
      }
    }finally{await Promise.allSettled(running.values());}
  }
}
