import {inputRecovery} from '../src/background/input-recovery';
function fixture(){const data:Record<string,unknown>={};let documentId='original',source='child';const storage={get:async(k:string)=>({[k]:structuredClone(data[k])}),set:async(d:Record<string,unknown>)=>{Object.assign(data,structuredClone(d));}};const frames=async()=>[{frameId:0,documentId,url:'https://test/'},{frameId:1,documentId:source,url:'https://child/'}];return {storage,frames,navigate:(id:string)=>{documentId=id;},replaceFrame:()=>{source='new-child';}};}
it('blocks active other input, recovered worker orphans, and tainted BFCache documents',async()=>{
 const f=fixture(),r=inputRecovery(f.storage,f.frames),d=await r.capture(1,'child');await r.begin(d,'one');
 await expect(r.assertWritable(1)).rejects.toMatchObject({code:'BROWSER_BUSY'});
 const restarted=inputRecovery(f.storage,f.frames);await expect(restarted.assertWritable(1)).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
 await r.finish(d,'one',true);await expect(r.assertWritable(1)).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
 f.navigate('fresh');await r.assertWritable(1);f.navigate('original');await expect(r.assertWritable(1)).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
 await r.removeTab(1);await r.assertWritable(1);
});
it('only acknowledges its own lease and source frame replacement does not clear a block',async()=>{
 const f=fixture(),r=inputRecovery(f.storage,f.frames),d=await r.capture(1,'child');await r.begin(d,'one');await r.finish(d,'one',false);await r.begin(d,'two');await r.finish(d,'one',false);
 await expect(r.assertWritable(1)).rejects.toMatchObject({code:'BROWSER_BUSY'});f.replaceFrame();expect(await r.current(d)).toBe(false);await r.finish(d,'two',true);await expect(r.assertWritable(1)).rejects.toThrow();
});
it('failed durable transitions remain closed after worker recreation',async()=>{
 const f=fixture(),r=inputRecovery(f.storage,f.frames),d=await r.capture(1);await r.begin(d,'one');f.storage.set=async()=>{throw Error('storage failed');};await expect(r.finish(d,'one',true)).rejects.toThrow();await expect(r.assertWritable(1)).rejects.toThrow();await expect(inputRecovery(f.storage,f.frames).assertWritable(1)).rejects.toThrow();
});

it('tab removal wins over a late finalizer for its old lease',async()=>{
 const f=fixture(),r=inputRecovery(f.storage,f.frames),d=await r.capture(1);await r.begin(d,'one');await r.removeTab(1);await r.finish(d,'one',true);
 expect((await f.storage.get('inputRecovery')).inputRecovery).toEqual([]);
});

it('goto can bootstrap a clean tab without frames but cannot bypass known uncertain state',async()=>{
 const f=fixture(),r=inputRecovery(f.storage,f.frames),d=await r.capture(1);const absent=inputRecovery(f.storage,async()=>[]);
 await absent.assertWritable(1,true);await expect(absent.assertWritable(1)).rejects.toThrow();await r.begin(d,'one');await r.finish(d,'one',true);await expect(absent.assertWritable(1,true)).rejects.toThrow();
});
it('goto after a verified clean reload is not blocked by an older reloaded document',async()=>{
 const f=fixture(),r=inputRecovery(f.storage,f.frames),d=await r.capture(1);
 await r.begin(d,'one');await r.finish(d,'one',true);
 // User reloads into a clean document and the agent verifies it is writable.
 f.navigate('reloaded');
 await r.assertWritable(1);
 // Later the tab lands on about:blank (no frames); goto should be allowed because the reloaded doc was clean.
 const noFrames=inputRecovery(f.storage,async()=>[]);
 await noFrames.assertWritable(1,true);
 // Returning via BFCache to the original tainted document still blocks.
 f.navigate('original');
 await expect(r.assertWritable(1)).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
});
it('the user can let a page go on after looking at it, in this worker and the next one',async()=>{
 const f=fixture(),r=inputRecovery(f.storage,f.frames),d=await r.capture(1);
 await r.begin(d,'one');await r.finish(d,'one',true);await expect(r.assertWritable(1)).rejects.toThrow('확인했어요, 계속');
 await r.clear(1);await r.assertWritable(1);await inputRecovery(f.storage,f.frames).assertWritable(1);expect(await r.status(1)).toEqual({required:false,pending:false});
 // An input that a stopped worker left behind.
 await r.begin(d,'two');const next=inputRecovery(f.storage,f.frames);await expect(next.assertWritable(1)).rejects.toThrow();await next.clear(1);await next.assertWritable(1);
});
it('letting a page go on does not end an input that is still on its way, and a later interruption counts again',async()=>{
 const f=fixture(),r=inputRecovery(f.storage,f.frames),d=await r.capture(1);
 await r.begin(d,'one');await r.clear(1);await expect(r.assertWritable(1)).rejects.toMatchObject({code:'BROWSER_BUSY'});
 await r.finish(d,'one',true);await expect(r.assertWritable(1)).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
});
