import assert from 'node:assert/strict';

/** Two ordinary live requests; only a real explicit response may use slot 3. */
export const PC_DISPATCH_POLICY=Object.freeze({ordinary:2,explicitResponse:3});
export function dispatchRole(value){
 assert(value===undefined||value==='ordinary'||value==='explicit-response','Unknown model dispatch role');
 return value??'ordinary';
}
export function canAdmitDispatch(liveRoles,role,policy=PC_DISPATCH_POLICY,metadata){
 assert.deepEqual(policy,PC_DISPATCH_POLICY,'Unsupported PC dispatch policy');
 const next=dispatchRole(role),records=liveRoles.map(value=>typeof value==='string'?{role:value}:value),bulk=metadata?.bulkPreparation;
 if(bulk){
  assert(typeof bulk.jobId==='string'&&bulk.jobId&&Number.isSafeInteger(bulk.concurrency)&&bulk.concurrency>0,'Invalid bulk dispatch authority');
  return records.every(value=>value.bulkPreparation?.jobId===bulk.jobId&&value.bulkPreparation.concurrency===bulk.concurrency)&&records.length<bulk.concurrency;
 }
 if(records.some(value=>value.bulkPreparation))return false;
 const ordinary=records.filter(value=>dispatchRole(value.role)==='ordinary').length;
 return liveRoles.length<policy.explicitResponse&&(next==='explicit-response'||ordinary<policy.ordinary);
}
