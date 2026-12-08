const test=require('node:test');
const assert=require('node:assert/strict');
const {make,plain}=require('./audit-harness');

function fixture(){
 const h=make();let now=0,nextTimer=0;const timers=new Map(),scans=[],actions={note:0,pay:0,create:0,close:0,switch:0};
 h.c.setTimeout=(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,at:now+ms});return id};h.c.clearTimeout=id=>timers.delete(id);h.c.performance={now:()=>now};
 const tick=ms=>{const end=now+ms;for(;;){const entry=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!entry)break;now=entry[1].at;timers.delete(entry[0]);entry[1].fn()}now=end};
 const body={tagName:'BODY',closest:()=>null};h.c.document.activeElement=body;
 h.c.isViewActive=id=>id==='pos-view';h.c.isLoginModalActive=()=>false;h.c.getTopActiveModal=()=>null;h.c.getActiveInvoicePreview=()=>null;
 h.run("db.products=[{id:'P',name:'QA',code:'1234',price:1000,stock:20,cost:12.5}];cart=[{id:'P',name:'QA',qty:2,price:1000}]");
 const grid=h.fields.get('pos-grid');grid.offsetParent={};grid.offsetHeight=100;
 const card={dataset:{id:'P'},isConnected:true,classList:{add(){},remove(){}},setAttribute(){},getAttribute:()=> 'P',click:()=>h.c.addCartClick('P')};grid.querySelectorAll=()=>[card];
 const category=h.fields.get('pos-cat');category.options=[{value:'',text:'All'},{value:'QA',text:'QA'}];
 Object.defineProperty(category,'selectedIndex',{get(){return category.value==='QA'?1:0},set(i){category.value=category.options[i].value}});
 const checkout=h.c.directCheckout;h.c.processGlobalBarcode=code=>scans.push(code);h.c.openOrderNoteModal=()=>actions.note++;h.c.directCheckout=()=>actions.pay++;
 h.c.setupGlobalShortcuts();h.c.initKeyboardNavigation();
 const key=(value,extra={})=>{
  const e={key:value,target:h.c.document.activeElement,ctrlKey:false,altKey:false,shiftKey:false,metaKey:false,defaultPrevented:false,
   preventDefault(){this.defaultPrevented=true},stopPropagation(){this.stopped=true},stopImmediatePropagation(){this.immediate=true;this.stopped=true},...extra};
  const handlers=h.events.filter(([type])=>type==='keydown');
  for(const capture of [true,false]){if(!capture&&e.stopped)break;for(const [,fn]of handlers.filter(row=>!!row[2]===capture)){fn(e);if(e.immediate)break}if(e.immediate)break}
  return e;
 };
 return {...h,body,card,category,tick,key,scans,actions,timers,checkout};
}

test('R01: existing +/=, -, and category keys settle once after 150ms',()=>{
 for(const [key,expected]of [['+',3],['=',3],['-',1]]){
  const h=fixture();h.key(key);assert.equal(h.run('cart[0].qty'),2);h.tick(149);assert.equal(h.run('cart[0].qty'),2);h.tick(1);assert.equal(h.run('cart[0].qty'),expected);h.tick(500);assert.equal(h.run('cart[0].qty'),expected);assert.equal(h.run('posBarcodeBlocked'),false);
 }
 const h=fixture();h.key('`');h.tick(150);assert.equal(h.category.value,'QA');assert.equal(h.run('posBarcodeBlocked'),false);
});
test('R01: configured letter and numeric shortcuts use their original handler once',()=>{
 for(const [action,key]of [['note','n'],['pay','p'],['note','1'],['tabNew','t']]){
  const h=fixture();h.c.createNewInvoiceTab=()=>h.actions.create++;h.run(`db.settings.shortcuts={${action}:${JSON.stringify(key.toUpperCase())}}`);h.key(key);h.tick(150);h.tick(500);
  assert.equal(h.actions[action==='tabNew'?'create':action],1,action);assert.equal(h.run('cart[0].qty'),2);assert.equal(h.run('posBarcodeBlocked'),false);
 }
});
test('R01: a fast code containing a configured action key never replays that action',()=>{
 for(const action of ['note','pay','newTab','tabNew']){
  const h=fixture();h.c.createNewInvoiceTab=()=>h.actions.create++;h.run(`db.settings.shortcuts={${action}:'N'}`);
  for(const key of '1N23')h.key(key);h.key('Enter');h.tick(500);assert.deepEqual(h.scans,['1N23']);assert.deepEqual(h.actions,{note:0,pay:0,create:0,close:0,switch:0});
 }
});
test('R01: delayed shortcuts cannot mutate a different focus, route, tab, modal or session',()=>{
 for(const interrupt of [h=>h.c.cancelPosBarcode(),h=>h.c.document.activeElement={tagName:'INPUT'},h=>h.run('activeTabId=2'),h=>h.c.getTopActiveModal=()=>({}),h=>h.run("currUser={id:'OTHER',role:'staff'}")]){
  const h=fixture();h.run("db.settings.shortcuts={pay:'P'}");h.key('p');interrupt(h);h.tick(500);assert.equal(h.actions.pay,0);
 }
});
test('R01: unknown short sequences discard; native Enter and Space remain available when idle',()=>{
 const h=fixture();h.key('x');h.key('y');h.tick(150);assert.equal(h.run('posBarcodeBlocked'),true);h.key('1');h.tick(500);assert.equal(h.run('cart[0].qty'),2);h.key('Escape');
 assert.equal(h.key(' ',{target:{tagName:'BUTTON',closest:()=>({})}}).defaultPrevented,false);
 assert.equal(h.key('Enter',{target:{tagName:'BUTTON',closest:()=>({})}}).defaultPrevented,false);
});
test('R02: Shift at the start or middle of uppercase codes keeps the scanner buffer',()=>{
 for(const chars of [[['Shift',{shiftKey:true}],['A',{shiftKey:true}],['B',{shiftKey:true}],['1'],['2']],[['1'],['2'],['Shift',{shiftKey:true}],['A',{shiftKey:true}],['B',{shiftKey:true}]]]){
  const h=fixture();for(const [key,extra]of chars)h.key(key,extra);h.key('Enter');h.tick(500);assert.deepEqual(h.scans,[chars[0][0]==='Shift'?'AB12':'12AB']);assert.equal(h.run('cart[0].qty'),2);
 }
});
test('R02: Ctrl/Alt/Meta, IME and focus interruptions still cancel scanner input',()=>{
 for(const event of [{key:'Control',ctrlKey:true},{key:'Alt',altKey:true},{key:'Meta',metaKey:true},{key:'Process',isComposing:true,keyCode:229}]){
  const h=fixture();h.key('1');h.key('2');h.key(event.key,event);h.key('A');h.key('B');h.key('Enter');h.tick(500);assert.deepEqual(h.scans,[]);assert.equal(h.run('cart[0].qty'),2);
 }
});
test('R03: session reset drops blocked state and stale timers without leaking an old item',()=>{
 const h=fixture();h.key('1');const stale=[...h.timers.values()][0].fn;h.c.clearWorkingSession();h.run("currUser={id:'STAFF',role:'staff'};isAuthenticated=true");h.c.loadTabState(1);
 assert.equal(h.run('posBarcodeBlocked'),false);stale();assert.equal(h.run('cart.length'),0);h.key('1');h.tick(150);assert.equal(h.run('cart[0].qty'),1);
});
test('R03: successful login clears stale blocked state even without an Enter event',async()=>{
 const h=fixture();h.run("posBarcodeBlocked=true");h.c.router=()=>{};h.c.renderNav=()=>{};h.fields.get('log-u').value='audit';h.fields.get('log-p').value='fixture';await h.c.login();assert.equal(h.run('posBarcodeBlocked'),false);
});
test('R03: changing route within one session still discards the remaining scan suffix',()=>{
 const h=fixture();h.key('1');h.c.cancelPosBarcode();h.key('2');h.key('3');h.tick(399);assert.equal(h.run('cart[0].qty'),2);assert.equal(h.run('posBarcodeBlocked'),true);h.tick(1);assert.equal(h.run('posBarcodeBlocked'),false);
});
test('R04: pending scan blocks every existing tab action, including configured F9 replacement',()=>{
 for(const [key,extra,setting]of [['F9',{}],['t',{ctrlKey:true}],['w',{ctrlKey:true}],['Tab',{ctrlKey:true}],['Tab',{ctrlKey:true,shiftKey:true}],['2',{ctrlKey:true}],['F10',{},"{newTab:'F10'}"]]){
  const h=fixture();h.run("invoiceTabs=[{id:1,cart:[]},{id:2,cart:[]}]");if(setting)h.run('db.settings.shortcuts='+setting);
  h.c.createNewInvoiceTab=()=>h.actions.create++;h.c.closeTab=()=>h.actions.close++;h.c.switchTab=()=>h.actions.switch++;
  h.key('1');const event=h.key(key,extra);h.tick(500);assert.equal(event.defaultPrevented,true,key);assert.deepEqual(h.actions,{note:0,pay:0,create:0,close:0,switch:0},key);h.key('Escape');
  h.key(key,extra);assert.equal(h.actions.create+h.actions.close+h.actions.switch,1,key);
 }
});
test('R04: payment/save remain blocked during incomplete input and never auto-replay',()=>{
 const h=fixture();let saved=0;h.c.saveOrderDraft=()=>saved++;
 for(const key of ['F4','F8']){h.key('1');h.key(key);h.tick(500);assert.equal(h.actions.pay,0);assert.equal(saved,0);h.key('Escape')}
});
test('linked business data is unchanged by discarded scans and tab guard checks',()=>{
 const h=fixture(),before=plain(h.run('db'));h.key('1');h.key('F9');h.tick(500);assert.deepEqual(plain(h.run('db')),before);assert.equal(h.writes.length,0);
});

test('recovery: stray input unlocks at exactly 400ms and never replays F4/F8',()=>{
 const h=fixture();h.key('a');h.tick(150);assert.equal(h.run('posBarcodeBlocked'),true);h.key('F4');h.tick(249);h.key('F8');assert.equal(h.run('posBarcodeBlocked'),true);h.tick(1);assert.equal(h.run('posBarcodeBlocked'),false);assert.equal(h.actions.pay,0);h.key('F4');assert.equal(h.actions.pay,1);
});
test('recovery: discarded printable suffix renews the deadline, controls/focus do not',()=>{
 const h=fixture();h.key('a');h.tick(200);const input={tagName:'INPUT',id:'pos-search',closest:()=>null};h.c.document.activeElement=input;
 h.events.find(([type])=>type==='focusin')[1]({target:input});h.tick(150);assert.equal(h.key('2').defaultPrevented,true);h.tick(49);h.key('F4');h.c.cancelPosBarcode();h.tick(350);assert.equal(h.run('posBarcodeBlocked'),true);h.tick(1);assert.equal(h.run('posBarcodeBlocked'),false);
});
test('recovery: expired deadline is checked on input even when a timer has not run',()=>{
 const h=fixture();let clock=0;h.c.performance={now:()=>clock};h.key('a');clock=150;h.tick(150);clock=400;h.key('F4');assert.equal(h.actions.pay,1);assert.equal(h.run('posBarcodeBlocked'),false);
});
test('recovery: stale recovery callback cannot clear a newer scan or a newer deadline',()=>{
 const h=fixture();h.key('a');h.tick(150);const old=[...h.timers.values()][0].fn;h.tick(100);h.key('2');old();assert.equal(h.run('posBarcodeBlocked'),true);h.tick(400);h.key('1');old();h.tick(150);assert.equal(h.run('cart[0].qty'),3);
});
test('recovery: Enter drops a suffix in search; Escape clears immediately without native idle interference',()=>{
 const h=fixture();h.key('a');h.tick(150);h.c.document.activeElement={tagName:'INPUT',id:'pos-search',closest:()=>null};assert.equal(h.key('1').defaultPrevented,true);assert.equal(h.key('Enter').defaultPrevented,true);assert.deepEqual(h.scans,[]);assert.equal(h.run('posBarcodeBlocked'),false);
 h.c.document.activeElement=h.body;h.key('a');h.tick(150);h.key('Escape');assert.equal(h.run('posBarcodeBlocked'),false);
});
test('recovery: composing/dead keys are not consumed or used to renew scanner timeout',()=>{
 const h=fixture();h.key('a');h.tick(150);h.c.document.activeElement={tagName:'INPUT',id:'ime-input',closest:()=>null};assert.equal(h.key('Process',{isComposing:true,keyCode:229}).defaultPrevented,false);assert.equal(h.key('Enter',{isComposing:true,keyCode:229}).defaultPrevented,false);h.tick(250);assert.equal(h.run('posBarcodeBlocked'),false);assert.deepEqual(h.scans,[]);
});
test('recovery: scanner leaves composing Escape to existing native/modal handlers and resets quarantine',()=>{
 const h=fixture();h.key('a');h.tick(150);h.c.document.activeElement={tagName:'INPUT',id:'ime-input',closest:()=>null};const event={key:'Escape',target:h.c.document.activeElement,isComposing:true,keyCode:229,defaultPrevented:false,preventDefault(){this.defaultPrevented=true}};h.c.handlePosBarcodeKey(event);assert.equal(event.defaultPrevented,false);assert.equal(h.run('posBarcodeBlocked'),false);h.tick(500);assert.deepEqual(h.scans,[]);
});
test('recovery: discarded repeated character starts idle from that character',()=>{
 const h=fixture();h.key('+');h.tick(100);h.key('+',{repeat:true});assert.equal(h.run('posBarcodeBlocked'),true);h.tick(399);assert.equal(h.run('posBarcodeBlocked'),true);h.tick(1);assert.equal(h.run('posBarcodeBlocked'),false);assert.equal(h.run('cart[0].qty'),2);
});
test('recovery: character invalidating the context becomes the latest discarded character',()=>{
 const h=fixture();h.key('+');h.tick(100);h.category.value='QA';h.key('+');assert.equal(h.run('posBarcodeBlocked'),true);h.tick(399);assert.equal(h.run('posBarcodeBlocked'),true);h.tick(1);assert.equal(h.run('posBarcodeBlocked'),false);assert.equal(h.run('cart[0].qty'),2);
});
test('quantity burst: ++, --, +- and aliases execute once per distinct stroke after last 150ms',()=>{
 for(const [text,qty]of [['++',4],['--',0],['+-',2],['==',4],['__',0]]){const h=fixture();for(const key of text){h.key(key);h.tick(40)}h.tick(109);assert.equal(h.run('cart[0]?.qty||0'),2);h.tick(1);assert.equal(h.run('cart[0]?.qty||0'),qty,text);assert.equal(h.run('posBarcodeBlocked'),false);h.tick(500);assert.equal(h.run('cart[0]?.qty||0'),qty,text)}
});
test('quantity burst: deleting last line continues sequentially on remaining last line',()=>{
 const h=fixture();h.run("cart=[{id:'A',qty:2,price:1000},{id:'P',qty:1,price:1000}];db.products.push({id:'A',name:'A',price:1000,stock:10})");h.key('-');h.tick(40);h.key('-');h.tick(150);assert.deepEqual(plain(h.run('cart.map(i=>({id:i.id,qty:i.qty}))')),[{id:'A',qty:1}]);
});
test('quantity burst: empty carts and conflicting bindings never invent actions',()=>{
 const h=fixture();h.run('cart=[]');h.key('+');h.key('+');h.tick(150);assert.equal(h.run('cart.length'),0);assert.equal(h.run('posBarcodeBlocked'),false);
 const c=fixture();c.run("db.settings.shortcuts={pay:'+'}");c.key('+');c.key('+');c.tick(150);assert.equal(c.actions.pay,0);assert.equal(c.run('cart[0].qty'),2);
});
test('quantity burst: live cart, mode, pointer, route and focus changes invalidate pending work',()=>{
 for(const change of [h=>h.run("cart=[{id:'P',qty:8,price:1000}]"),h=>h.run('isReturnExchangeMode=true'),h=>h.c.cancelPosBarcode(),h=>h.c.document.activeElement={tagName:'INPUT'}]){const h=fixture();h.key('+');h.key('+');change(h);const before=plain(h.run('cart'));h.tick(150);assert.deepEqual(plain(h.run('cart')),before)}
});
test('quantity burst: barcode terminators always win, including symbol-only four-character codes',()=>{
 for(const code of ['+123','-123','++++','1N23']){const h=fixture();for(const key of code)h.key(key);h.key('Enter');h.tick(500);assert.deepEqual(h.scans,[code]);assert.equal(h.run('cart[0].qty'),2)}
});

function financialFixture({customPrice,percent=false}={}){
 const h=fixture();h.run("Object.assign(db.products[0],{wholesalePrice:800,minWholesaleQty:10});db.custs.push({id:'C',name:'Customer',customerType:'retail',points:100,debt:80,totalBuy:5000});db.suppliers=[{id:'S',name:'Supplier',debt:200}];Object.assign(db.settings,{pointsEnabled:true,pointsRate:1,pointsValue:1000});cust=db.custs.find(c=>c.id==='C');cart=[{...db.products[0],qty:9}]");
 if(customPrice!==undefined)h.run(`cart[0].customPrice=${customPrice};cart[0].customLineTotal=1`);
 h.fields.get('cart-cust').value='Customer';h.fields.get('cart-discount').value=percent?'10':'800';h.fields.get('discount-type').value=percent?'percent':'amount';h.fields.get('cart-pay-method').value='CASH';h.fields.get('cart-customer-give').value='10000';h.fields.get('cart-use-points').checked=true;h.fields.get('cart-points-input').value='2';h.c.saveCurrentTabState();
 h.key('+');h.tick(40);h.key('+');h.tick(150);return h;
}
for(const [name,options,expected]of [
 ['wholesale threshold',{},{subtotal:8800,discount:800,total:6000,points:158,totalBuy:11000,price:800}],
 ['percent discount',{percent:true},{subtotal:8800,discount:880,total:6000,points:158,totalBuy:11000,price:800}],
 ['manual price',{customPrice:1200},{subtotal:13200,discount:800,total:10000,points:198,totalBuy:15000,price:1200}]
])test('financial linkage after ++: '+name,async()=>{
 const h=financialFixture(options);assert.equal(h.run('cart[0].qty'),11);assert.equal(h.run('cart[0].customLineTotal'),undefined);await h.checkout();
 const inv=plain(h.run('db.invoices[0]'));assert.equal(inv.items[0].qty,11);assert.equal(inv.items[0].price,expected.price);assert.equal(inv.items[0].lineTotal,expected.subtotal);assert.equal(inv.subtotal,expected.subtotal);assert.equal(inv.discount,expected.discount);assert.equal(inv.pointsUsed,2);assert.equal(inv.pointsValue,2000);assert.equal(inv.total,expected.total);assert.equal(inv.given,10000);assert.equal(inv.change,10000-expected.total);assert.equal(inv.custId,'C');
 assert.deepEqual(plain(h.run("[db.products[0].stock,db.products[0].cost,db.custs.find(c=>c.id==='C').points,db.custs.find(c=>c.id==='C').totalBuy,db.custs.find(c=>c.id==='C').debt,db.suppliers[0].debt]")),[9,12.5,expected.points,expected.totalBuy,80,200]);
 const stock=plain(h.run('db.stockHistory[0]'));assert.equal(stock.qty,11);assert.equal(stock.productId,'P');assert.equal(stock.price,expected.price);assert.equal(stock.total,expected.subtotal);assert.equal(stock.source,'sale');assert.ok(stock.note.includes(inv.id));assert.equal(h.run('cart.length'),0);assert.equal(h.writes.at(-1).invoices[0].total,expected.total);
});
test('financial linkage: failed persistence rolls back invoice, stock, points, totals and keeps edited cart',async()=>{
 const h=financialFixture(),before=plain(h.run('db'));let attempts=0;h.c.ntkiot.data.save=async()=>{attempts++;return {ok:false,committed:false,code:'IO_FAILED'}};await h.checkout();assert.equal(attempts,1);assert.deepEqual(plain(h.run('db')),before);assert.equal(h.run('cart[0].qty'),11);assert.equal(h.run('activeDataMutation'),null);
});
test('quantity burst: configured quantity letters work without interpreting mixed barcode text as commands',()=>{
 const h=fixture();h.run("db.settings.shortcuts={cartIncrease:'K'}");h.key('k');h.key('k');h.tick(150);assert.equal(h.run('cart[0].qty'),4);
 const c=fixture();c.run("db.settings.shortcuts={cartIncrease:'K',note:'K'}");c.key('k');c.key('k');c.tick(150);assert.equal(c.actions.note,0);assert.equal(c.run('cart[0].qty'),2);c.tick(250);c.key('k');c.tick(150);assert.equal(c.actions.note,1);
});
test('quantity burst: pay during collection cancels the batch and does not replay at recovery',()=>{
 const h=fixture();h.key('+');h.key('+');h.key('F4');h.tick(500);assert.equal(h.run('cart[0].qty'),2);assert.equal(h.actions.pay,0);assert.equal(h.run('posBarcodeBlocked'),false);h.key('F4');assert.equal(h.actions.pay,1);
});
