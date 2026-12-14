import {test,expect} from '@playwright/test';
import {startWorld,type World} from './harness';
let world:World;
test.beforeAll(async()=>{world=await startWorld();console.log('WP2 runtime '+JSON.stringify(world.runtime));});
test.afterAll(async()=>{await world?.stop();});
test.afterEach(async()=>{
  const status=await world.admin('status.get');
  if(status.operation)await world.mcp.call('browser_tabs',{action:'release',operationId:status.operation.id});
  for(const page of world.context.pages())if(page!==world.adminPage)await page.close();
});
for(const type of ['checkbox','radio','range','color','range-constrained'])test(`F4 closes untouched ${type} and preserves edits`,async()=>{
  const created=await world.ok('browser_tabs',{action:'new',url:world.fixture.base+'/board.html'}),operationId=created.operationId!;
  const page=world.context.pages().find(p=>p.url().includes('/board.html'))!;
  await page.evaluate(type=>{document.body.innerHTML=type==='range-constrained'?'<input type="range" min="20" max="40">':`<input type="${type}">`;},type);
  await world.ok('browser_snapshot',{operationId});
  await page.evaluate(type=>{const el=document.querySelector('input')!;if(type==='checkbox'||type==='radio')el.checked=true;else el.value=type==='color'?'#abcdef':'75';},type);
  expect((await world.mcp.call('browser_tabs',{action:'close',operationId})).error?.code).toBe('ELEMENT_NOT_INTERACTABLE');
  expect(page.isClosed()).toBe(false);
  await page.evaluate(type=>{document.body.innerHTML=type==='range-constrained'?'<input type="range" min="20" max="40">':`<input type="${type}">`;},type);
  await world.ok('browser_snapshot',{operationId});
  expect((await world.ok('browser_tabs',{action:'close',operationId})).verified?.closed).toBe(true);
});
test('F8 repeated fill and click keep unlabeled editable refs',async()=>{
  const page=await world.open('board.html');
  await page.evaluate(()=>{document.body.innerHTML='<div contenteditable="true" role="textbox">old</div>';});
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId});
  const ref=snap.data.frames[0].elements.find((el:any)=>el.name==='old').ref;
  await world.ok('browser_fill',{operationId,ref,text:'hello'});
  await world.ok('browser_fill',{operationId,ref,text:'hello again'});
  await world.ok('browser_click',{operationId,ref});
  expect(await page.locator('[contenteditable]').textContent()).toBe('hello again');
});
test('a native slider is listed as a slider and fill sets its number',async()=>{
  const page=await world.open('board.html');
  await page.evaluate(()=>{
    document.body.innerHTML='<input type="range" aria-label="Storage" min="3" max="10000" step="1" value="100"><output id="out"></output>';
    document.querySelector('input')!.addEventListener('input',event=>{document.getElementById('out')!.textContent=(event.target as HTMLInputElement).value+' TB';});
  });
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId});
  const slider=snap.data.frames[0].elements.find((el:any)=>el.name==='Storage');
  expect(slider).toMatchObject({role:'slider',value:'100',min:'3',max:'10000'});
  const filled=await world.ok('browser_fill',{operationId,ref:slider.ref,text:'50'});
  expect(filled.verified).toMatchObject({value:'50',matches:true});
  expect(await page.locator('#out').textContent()).toBe('50 TB');
  // Chrome keeps a slider inside its bounds: the result says what it holds instead of reporting a match.
  const clamped=await world.ok('browser_fill',{operationId,find:'Storage',text:'99999'});
  expect(clamped.verified).toMatchObject({value:'10000',matches:false,min:'3',max:'10000'});
  expect((await world.mcp.call('browser_fill',{operationId,find:'Storage',text:'many'})).error?.code).toBe('INVALID_PARAMS');
});
test('a ref counted on past a cut list is answered with the part of the list that holds it',async()=>{
  const page=await world.open('board.html');
  await page.evaluate(()=>{document.body.innerHTML=Array.from({length:45},(_,i)=>`<input aria-label="field${i+1}">`).join('');});
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId,maxElements:40});
  const last=snap.data.frames[0].elements.at(-1).ref as string;
  expect(last).toMatch(/e40$/);
  // The 41st field is just past the cut. A model that counts on names a ref nobody printed.
  const failed=await world.mcp.call('browser_fill',{operationId,ref:last.replace(/e40$/,'e41'),text:'x'});
  expect(failed.error).toMatchObject({code:'STALE_ELEMENT',details:{unlisted:true,elementOffset:40}});
  expect(failed.error!.message).toContain('elementOffset=40');
  const listed=(failed.data as any).snapshot.frames[0].elements;
  expect(listed[0]).toMatchObject({name:'field41'});
  expect(listed[0].ref).toMatch(/e41$/);
  await world.ok('browser_fill',{operationId,ref:listed[0].ref,text:'x'});
  expect(await page.locator('[aria-label="field41"]').inputValue()).toBe('x');
  // The same inside a batch.
  const batch=await world.mcp.call('browser_batch',{operationId,steps:[{tool:'fill',ref:last.replace(/e40$/,'e42'),text:'y'}]});
  expect(batch.error).toMatchObject({code:'STALE_ELEMENT',details:{unlisted:true,elementOffset:40}});
  expect((batch.data as any).snapshot.frames[0].elements[1]).toMatchObject({name:'field42'});
  // A list printed to its end, or a filtered one, has no further part: the answer names none and the
  // attached snapshot is the ordinary one, from the first element.
  for(const args of [{maxElements:150},{maxElements:3,query:'field4'}]){
    const taken=await world.ok('browser_snapshot',{operationId,...args}),ref=(taken.data.frames[0].elements[0].ref as string).replace(/e1$/,'e60');
    const refused=await world.mcp.call('browser_fill',{operationId,ref,text:'z'});
    expect(refused.error).toMatchObject({code:'STALE_ELEMENT',details:{unlisted:true}});
    expect(refused.error!.details).not.toHaveProperty('elementOffset');
    expect(refused.error!.message).not.toContain('elementOffset');
    expect((refused.data as any).snapshot.frames[0].elements[0]).toMatchObject({name:'field1'});
  }
});
test('a ref counted on past a cut list inside an iframe is answered with that frame\'s next part',async()=>{
  const page=await world.open('frames.html');
  await page.evaluate(()=>{document.body.innerHTML='<button>one</button><button>two</button><button>three</button><iframe src="form.html" style="width:600px;height:400px"></iframe>';});
  const child=page.frameLocator('iframe');
  await expect(child.getByRole('button',{name:'저장'})).toBeVisible();
  await page.frames()[1]!.evaluate(()=>{document.body.innerHTML=Array.from({length:45},(_,i)=>`<input aria-label="field${i+1}">`).join('');});
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId,maxElements:40});
  const frames=snap.data.frames as any[],inner=frames.find(frame=>frame.elements.some((e:any)=>e.name==='field1'));
  // The limit is counted per frame: the parent's three buttons do not use up the iframe's 40.
  expect(frames.find(frame=>frame.frameId===0).elements).toHaveLength(3);
  expect(inner).toMatchObject({elementsTotal:45,elementsNextOffset:40});
  const last=inner.elements.at(-1).ref as string;
  expect(last).toMatch(/e40$/);
  const failed=await world.mcp.call('browser_fill',{operationId,ref:last.replace(/e40$/,'e41'),text:'x'});
  expect(failed.error).toMatchObject({code:'STALE_ELEMENT',details:{unlisted:true,elementOffset:40}});
  const listed=((failed.data as any).snapshot.frames as any[]).find(frame=>frame.frameId===inner.frameId).elements;
  expect(listed[0]).toMatchObject({name:'field41'});
  expect(listed[0].ref).toMatch(new RegExp(`f${inner.frameId}e41$`));
  await world.ok('browser_fill',{operationId,ref:listed[0].ref,text:'x'});
  expect(await child.locator('[aria-label="field41"]').inputValue()).toBe('x');
});
test('a target under a consent layer is answered with that layer\'s controls',async()=>{
  const page=await world.open('hit-target.html');
  await page.evaluate(()=>{
    const layer=document.createElement('div');
    layer.id='consent'; layer.style.cssText='position:fixed;inset:0;z-index:99;background:#fff';
    layer.innerHTML='<div><p>We value your privacy. This site uses cookies.</p><a href="#policy">Cookie policy</a> <button id="accept">Accept all</button> <button id="reject">Reject</button></div>';
    layer.querySelector('#accept')!.addEventListener('click',()=>layer.remove());
    document.body.append(layer);
  });
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId});
  const idle=snap.data.frames[0].elements.find((e:any)=>e.name==='Does nothing').ref as string;
  // The model's snapshot stays usable however often the covered click is refused.
  let refused:any;
  for(let i=0;i<7;i++) refused=await world.mcp.call('browser_click',{operationId,ref:idle});
  expect(refused.error).toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
  const covering=refused.error.details.coveredBy;
  expect(covering.text).toContain('We value your privacy');
  expect(refused.error.details.target).toMatchObject({name:"Does nothing",role:"button",ref:idle});
  expect(refused.error.details.recovery).toBe("inspect-controls");
  expect(refused.error.message).toContain("snapshot");
  expect(refused.error.message).not.toContain("repeat this action");
  expect(await page.locator('#consent').count()).toBe(1);
  expect(covering.controls.map((c:any)=>c.name)).toEqual(['Accept all','Reject','Cookie policy']);
  expect(covering.controls[0]).toMatchObject({role:'button'});
  expect(refused.error.message).toContain('details.coveredBy.controls');
  await world.ok('browser_click',{operationId,ref:covering.controls[0].ref});
  expect(await page.locator('#consent').count()).toBe(0);
  await world.ok('browser_click',{operationId,ref:idle});
  // A control of the layer is an ordinary ref: one that is gone answers as stale.
  const gone=await world.mcp.call('browser_click',{operationId,ref:covering.controls[1].ref});
  expect(gone.error).toMatchObject({code:'STALE_ELEMENT'});
});
test('a target under a consent backdrop is answered with the controls of the banner beside it',async()=>{
  const page=await world.open('hit-target.html');
  // The usual consent manager: an empty backdrop takes the hit, the banner with the buttons is its sibling.
  // The backdrop closes on a click of its own and says so with a pointer cursor: it is still no control of the layer.
  // A toolbar stacked under the backdrop is no part of what covers the target.
  await page.evaluate(()=>{
    const cmp=document.createElement('div');
    cmp.id='cmp';
    cmp.innerHTML='<div style="position:fixed;top:0;left:0;z-index:5"><button>Site menu</button></div>'
      +'<div id="filter" class="cmp-filter" style="position:fixed;inset:0;z-index:98;background:rgba(0,0,0,.4);cursor:pointer"></div>'
      +'<div id="prefs" style="position:fixed;display:none"><button>Save preferences</button></div>'
      +'<div id="banner" style="position:fixed;left:0;right:0;bottom:0;height:120px;z-index:99;background:#fff"><div role="dialog" aria-modal="true"><p>This website uses cookies.</p><button id="deny">Do Not Consent</button> <button id="ok">I Consent</button></div></div>';
    cmp.querySelector('#ok')!.addEventListener('click',()=>cmp.remove());
    document.body.append(cmp);
  });
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId});
  const idle=snap.data.frames[0].elements.find((e:any)=>e.name==='Does nothing').ref as string;
  const refused:any=await world.mcp.call('browser_click',{operationId,ref:idle});
  expect(refused.error).toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
  const covering=refused.error.details.coveredBy;
  expect(covering.controls.map((c:any)=>c.name)).toEqual(['Do Not Consent','I Consent']);
  expect(covering.text).toContain('This website uses cookies');
  expect(refused.error.message).toContain('details.coveredBy.controls');
  await world.ok('browser_click',{operationId,ref:covering.controls[1].ref});
  expect(await page.locator('#cmp').count()).toBe(0);
  await world.ok('browser_click',{operationId,ref:idle});
  // A plain element over the target is no backdrop: what is positioned beside it is not offered as its controls.
  await page.evaluate(()=>{
    const idle=document.getElementById('idle')!,wrap=document.createElement('span');
    wrap.style.cssText='position:relative;display:inline-block';
    idle.replaceWith(wrap);
    wrap.innerHTML='<span id="badge" style="position:absolute;inset:0;z-index:2;cursor:pointer"></span><button id="quick" style="position:absolute;left:300px;top:0;z-index:3">Quick view</button>';
    wrap.prepend(idle);
  });
  const badge:any=await world.mcp.call('browser_click',{operationId,ref:idle});
  expect(badge.error).toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
  expect(badge.error.details.coveredBy.controls).toBeUndefined();
});
test('a covering popup whose close mark is a bare icon lists it by its class',async()=>{
  const page=await world.open('hit-target.html');
  // No role, no name, no onclick attribute: a pointer cursor and a class are all the page gives.
  await page.evaluate(()=>{
    const popup=document.createElement('div');
    popup.id='promo'; popup.style.cssText='position:fixed;inset:0;z-index:99;background:#fff';
    popup.innerHTML='<button class="x9f3a" style="width:24px;height:24px"></button><span class="promo__close icon-exit" style="cursor:pointer;display:inline-block;width:24px;height:24px"></span><span style="cursor:pointer;display:inline-block;width:24px;height:24px"></span><p>Sign up to receive our letters.</p><input aria-label="Email"> <button>Submit</button>';
    popup.querySelector('.promo__close')!.addEventListener('click',()=>popup.remove());
    document.body.append(popup);
  });
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId});
  const idle=snap.data.frames[0].elements.find((e:any)=>e.name==='Does nothing').ref as string;
  const refused:any=await world.mcp.call('browser_click',{operationId,ref:idle});
  const controls=refused.error.details.coveredBy.controls;
  // Named buttons lead, then the unnamed marks; the mark with nothing to tell it by stays out.
  expect(controls.map((c:any)=>[c.role,c.name,c.hint])).toEqual([['button','Submit',undefined],['button','','x9f3a'],['clickable','','promo__close icon-exit'],['textbox','Email',undefined]]);
  await world.ok('browser_click',{operationId,ref:controls[2].ref});
  expect(await page.locator('#promo').count()).toBe(0);
  await world.ok('browser_click',{operationId,ref:idle});
});
test('a target under a web-component dialog is answered with the controls slotted into it',async()=>{
  const page=await world.open('hit-target.html');
  // The dialog lives in a shadow root; its text and buttons are light children shown through a slot.
  await page.evaluate(()=>{
    const host=document.createElement('x-consent');
    host.attachShadow({mode:'open'}).innerHTML='<dialog open style="position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;z-index:99"><div class="scroller" style="position:absolute;inset:0"><slot></slot></div></dialog>';
    host.innerHTML='<div style="position:absolute;left:0;right:0;bottom:0"><p>Select Accept All to allow these technologies.</p><button id="all">Accept All</button> <button id="some">Required Only</button></div>';
    host.querySelector('#all')!.addEventListener('click',()=>host.remove());
    document.body.append(host);
  });
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId});
  const idle=snap.data.frames[0].elements.find((e:any)=>e.name==='Does nothing').ref as string;
  const refused:any=await world.mcp.call('browser_click',{operationId,ref:idle});
  expect(refused.error).toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
  const covering=refused.error.details.coveredBy;
  expect(covering.controls.map((c:any)=>c.name)).toEqual(['Accept All','Required Only']);
  expect(covering.text).toContain('Select Accept All');
  await world.ok('browser_click',{operationId,ref:covering.controls[0].ref});
  expect(await page.locator('x-consent').count()).toBe(0);
  await world.ok('browser_click',{operationId,ref:idle});
});
test('a web-component button is named by the label slotted into it',async()=>{
  const page=await world.open('hit-target.html');
  // Design-system buttons keep the real <button> in a shadow root and show the host's text through a slot.
  await page.evaluate(()=>{
    for(const [id,label] of [['ok','Accept All'],['no','Required Only']]){
      const host=document.createElement('x-button');
      host.id=id; host.textContent=label;
      host.attachShadow({mode:'open'}).innerHTML='<button class="root"><span class="label"><slot></slot></span></button>';
      document.querySelector('main')!.prepend(host);
    }
    (window as any).pressed=[];
    document.querySelector('#ok')!.shadowRoot!.querySelector('button')!.addEventListener('click',()=>(window as any).pressed.push('ok'));
  });
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId});
  const names=snap.data.frames[0].elements.filter((e:any)=>e.inShadow).map((e:any)=>[e.role,e.name]);
  expect(names).toEqual([['button','Required Only'],['button','Accept All']]);
  await world.ok('browser_click',{operationId,find:'Accept All'});
  expect(await page.evaluate(()=>(window as any).pressed)).toEqual(['ok']);
});
test('F11 pointer side effects are never reported as unexecuted',async()=>{
  const page=await world.open('board.html');
  await page.evaluate(()=>{
    document.body.innerHTML='<button>Menu</button><div id="overlay" hidden>Open</div>';
    document.querySelector('button')!.addEventListener('mousedown',()=>{document.getElementById('overlay')!.hidden=false;document.querySelector('button')!.hidden=true;});
  });
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId});
  const ref=snap.data.frames[0].elements.find((el:any)=>el.name==='Menu').ref;
  const outcome=await world.mcp.call('browser_click',{operationId,ref});
  expect(outcome.error).toMatchObject({code:'EXECUTION_UNKNOWN',retry:'unsafe'});
  expect(outcome.executed).toBe('unknown');
  await expect(page.locator('#overlay')).toBeVisible();
});
test('R6 textarea fills keep refs but authored default replacement invalidates them',async()=>{
  const page=await world.open('board.html');
  await page.evaluate(()=>{document.body.innerHTML='<textarea>First record</textarea>';});
  const operationId=await world.attach(page),snap=await world.ok('browser_snapshot',{operationId}),ref=snap.data.frames[0].elements[0].ref;
  await world.ok('browser_fill',{operationId,ref,text:'edited once'});
  await world.ok('browser_fill',{operationId,ref,text:'edited twice'});
  await page.locator('textarea').evaluate(el=>{const textarea=el as HTMLTextAreaElement;textarea.defaultValue='Second record';textarea.value='Second record';});
  expect((await world.mcp.call('browser_fill',{operationId,ref,text:'wrong record'})).error?.code).toBe('STALE_ELEMENT');
  await expect(page.locator('textarea')).toHaveValue('Second record');
});
