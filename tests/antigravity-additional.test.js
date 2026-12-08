const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {make, plain} = require('./audit-harness');
const model = require('../data-model');

test('K01: bootstrap projects only safe notification preferences and preserves missing defaults', () => {
    const result = model.bootstrapSettings({name:'QA', bank:'secret', notificationPreferences:{version:9,enabled:false,disabledEventIds:['a','a',4],secret:'hidden'}});
    assert.deepEqual(result, {name:'QA',notificationPreferences:{version:1,enabled:false,disabledEventIds:['a']}});
    assert.deepEqual(model.bootstrapSettings({notificationPreferences:{enabled:'false'}}), {notificationPreferences:{version:1}});
    assert.equal(Object.hasOwn(model.bootstrapSettings({}), 'notificationPreferences'), false);
});
test('K02: runtime icon is included in the package and doctor', () => {
    assert.ok(require('../package.json').build.files.includes('icon.png'));
    assert.ok(fs.existsSync(require.resolve('../icon.png')));
    assert.match(fs.readFileSync(require.resolve('../scripts/doctor.js'),'utf8'), /'icon.png'/);
});
test('K07: clearing a cart clears its note and Undo restores the original linked tab', async () => {
    const h=make(); h.run("cart=[{id:'P',qty:1,price:1000}];window.orderNote='Keep note';saveCurrentTabState();clearCart()");
    assert.equal(h.run('window.orderNote'), '');
    assert.equal(h.run('invoiceTabs[0].payment.note'), '');
    await h.c.performUndo();
    assert.equal(h.run('window.orderNote'), 'Keep note');
    assert.equal(h.run('invoiceTabs[0].payment.note'), 'Keep note');
    assert.equal(h.run('cart[0].id'), 'P');
});
test('K08: session reset restores payment/category/salary defaults without dropping options', () => {
    const h=make(); for(const id of ['cart-pay-method','pay-method','pos-cat','staff-period']) h.fields.get(id).value='STALE';
    const options=h.fields.get('cart-pay-method').innerHTML='unchanged';h.c.clearWorkingSession();
    for(const id of ['cart-pay-method','pay-method']) assert.equal(h.fields.get(id).value,'CASH');
    assert.equal(h.fields.get('pos-cat').value,''); assert.equal(h.fields.get('staff-period').value,'month');
    assert.equal(h.fields.get('cart-pay-method').innerHTML,options);
});
test('K10: compatibility checkout cannot persist an empty invoice', async () => {
    const h=make(); await h.c.finishOrder(); assert.equal(h.run('db.invoices.length'),0); assert.equal(h.writes.length,0);
    assert.equal(h.run('activeDataMutation'),null);
});
test('K11: empty invoice discount means zero; invalid and negative values remain rejected', () => {
    const h=make();h.run('editingInvoiceItems=[]');h.fields.set('edit-inv-discount',{value:''});
    for(const value of ['', '  ']){h.fields.get('edit-inv-discount').value=value;assert.equal(h.c.getEditedInvoiceTotals(null).discount,0)}
    for(const value of ['-1','abc']){h.fields.get('edit-inv-discount').value=value;assert.equal(h.c.getEditedInvoiceTotals(null).discount,null)}
});
test('K12: fractional stock cost round-trips and preview/save agree without changing supplier debt', async () => {
    const h=make();h.run("db.products=[{id:'P',name:'QA',code:'P',cost:12.5,stock:20,price:100}];db.suppliers=[{id:'S',name:'Supplier',debt:80}]");
    h.c.selectStockInProduct('P');assert.equal(h.fields.get('si-price').value,'12,5');
    h.fields.get('si-qty').value='1.5';h.fields.get('si-supplier').value='S';h.c.updateStockTotal();
    assert.equal(h.fields.get('si-total').value,h.run('money(18.75)'));
    await h.c.saveStockIn();
    assert.deepEqual(plain(h.run('[db.products[0].stock,db.products[0].cost,db.stockHistory[0].total,db.stockHistory[0].supplierId,db.suppliers[0].debt]')),[21.5,12.5,18.75,'S',80]);
    h.fields.get('si-price').value='0';await h.c.saveStockIn();assert.equal(h.run('db.products[0].cost'),12.5);
});
test('K12: stock formatter keeps decimal input and rejects malformed money without rewriting it as positive', () => {
    const h=make();const input={value:'1234,50',selectionStart:7,setSelectionRange(){}};
    h.c.formatMoneyInput(input,{allowFraction:true});assert.equal(input.value,'1.234,50');
    for(const value of ['-12,5','abc','1,2,3']){input.value=value;h.c.formatMoneyInput(input,{allowFraction:true});assert.equal(input.value,value);assert.equal(h.c.parseNonNegativeMoneyInput(input.value),null)}
    input.value='1234';h.c.formatMoneyInput(input);assert.equal(input.value,'1.234');
});
test('K13: inventory omits selection while management retains bulk and row actions', () => {
    const h=make(), row={id:1,date:'2026-12-08',type:'in',qty:1,price:2,total:2,productName:'QA'};
    const inventory=h.c.renderStockHistoryRows([row],true,50,false),management=h.c.renderStockHistoryRows([row],true);
    assert.doesNotMatch(inventory,/checkbox|stock-history-select/);assert.equal((inventory.match(/<td /g)||[]).length,9);
    assert.match(inventory,/deleteStockEntry/);assert.match(management,/checkbox/);
    assert.match(h.c.renderStockHistoryRows([],true,50,false),/colspan="9"/);
});
test('K15: salary spreadsheet uses the same normalized base and commission as the salary view', () => {
    const h=make();h.run("db.users[0].baseSalary='125000';db.users[0].commission='invalid'");let exported;
    h.c.exportToExcel=data=>exported=plain(data);h.c.exportStaffSalaryExcel();
    assert.equal(exported[0][2],125000);assert.equal(exported[0][3],'0%');assert.equal(exported[0][7],125000);
});
test('K18: customer import counts duplicate and invalid rows while preserving financial links', async () => {
    const h=make();h.run("db.custs.push({id:'C',name:'Existing',phone:'123',points:30,debt:90,totalBuy:1000});importedData=[{Name:'Existing',Phone:'123'},{Name:'New',Phone:'456'},{Name:''}];importColumnMap={Name:'name',Phone:'phone'}");
    h.fields.get('import-type').value='customers';h.fields.get('import-skip-existing').checked=false;h.fields.get('import-update-existing').checked=false;
    const before=plain(h.run("db.custs.find(c=>c.id==='C')"));await h.c.confirmImport();
    assert.deepEqual(plain(h.run("db.custs.find(c=>c.id==='C')")),before);assert.equal(h.run('db.custs.length'),3);
    assert.match(h.toasts.map(x=>x[0]).join('\n'),/Bỏ qua: 2/i);
});
test('K19: inherited stock types/sources never resolve to object prototype values', () => {
    const h=make();for(const type of ['__proto__','constructor','toString']){
        assert.equal(h.c.getStockHistoryDisplayNote({source:type,type}),'-');
        const html=h.c.renderStockHistoryRows([{id:1,date:'2026-12-08',type,source:type,productName:'QA',qty:1}],true);
        assert.match(html,new RegExp('>'+type+'</span>'));assert.doesNotMatch(html,/native code|\[object Object\]/);
    }
});

function scannerFixture() {
    const h=make();h.c.isViewActive=id=>id==='pos-view';h.c.getActiveInvoicePreview=()=>null;h.c.getTopActiveModal=()=>null;
    h.run("db.products=[{id:'P',name:'QA',code:'1234',price:1000,stock:20}]");
    const card={dataset:{id:'P'},isConnected:true,classList:{add(){},remove(){}}};
    h.fields.get('pos-grid').querySelectorAll=()=>[card];let adds=0,scans=[];
    h.c.addCartClick=id=>{assert.equal(id,'P');adds++};h.c.processGlobalBarcode=code=>scans.push(code);
    const event=(key,extra={})=>({key,target:{tagName:'BODY',closest:()=>null},ctrlKey:false,altKey:false,shiftKey:false,metaKey:false,preventDefault(){this.defaultPrevented=true},stopImmediatePropagation(){this.stopped=true},...extra});
    const send=(key,extra)=>{const e=event(key,extra);h.c.handlePosBarcodeKey(e);return e};
    const expire=()=>h.timers.filter(t=>t.ms===150).at(-1)?.fn();
    return {...h,card,send,expire,adds:()=>adds,scans};
}
test('K05: fast scanner input owns digits and Enter exactly once', () => {
    const h=scannerFixture();for(const key of '1234')h.send(key);h.send('Enter');h.expire();assert.equal(h.adds(),0);assert.deepEqual(h.scans,['1234']);
    const native=h.send('Enter');assert.equal(native.defaultPrevented,undefined);
});
test('K05: one digit waits 150ms, adds the captured product once, and zero clears category', () => {
    const h=scannerFixture();h.send('1');assert.equal(h.adds(),0);h.expire();assert.equal(h.adds(),1);h.expire();assert.equal(h.adds(),1);
    h.fields.get('pos-cat').value='QA';h.send('0');h.expire();assert.equal(h.fields.get('pos-cat').value,'');assert.equal(h.adds(),1);
});
test('K05: incomplete scans discard their suffix and never replay numeric shortcuts', () => {
    for(const sequence of ['12','AB','1234']){const h=scannerFixture();for(const key of sequence)h.send(key);h.expire();h.send('1');h.expire();assert.equal(h.adds(),0);assert.deepEqual(h.scans,[]);h.send('Escape');h.send('1');h.expire();assert.equal(h.adds(),1)}
    const short=scannerFixture();short.send('1');short.send('Enter');short.expire();assert.equal(short.adds(),0);
});
test('K05: pending or blocked input cannot invoke pay/save or tab shortcuts', () => {
    for(const [key,extra] of [['F4',{}],['F8',{}],['t',{ctrlKey:true}],['1',{ctrlKey:true}]]){
        const h=scannerFixture();h.send('1');assert.equal(h.send(key,extra).defaultPrevented,true);h.expire();assert.equal(h.adds(),0);assert.deepEqual(h.scans,[]);
    }
});
test('K05: context, IME, focus, modal and session interruptions cannot run a late callback', () => {
    for(const mutate of [h=>h.run('activeTabId=2'),h=>h.run('isAuthenticated=false'),h=>h.c.getTopActiveModal=()=>({}),h=>h.c.document.activeElement={},h=>h.fields.get('pos-cat').value='changed']){
        const h=scannerFixture();h.send('1');mutate(h);h.expire();assert.equal(h.adds(),0);
    }
    for(const extra of [{isComposing:true},{ctrlKey:true},{metaKey:true},{altKey:true},{target:{tagName:'INPUT',id:'pos-search'}}]){
        const h=scannerFixture();h.send('1');h.send('a',extra);h.expire();assert.equal(h.adds(),0);
    }
    const h=scannerFixture();h.send('1');const stale=h.timers.at(-1);h.c.cancelPosBarcode();h.c.resetPosBarcode();h.send('1');stale.fn();assert.equal(h.adds(),0);h.expire();assert.equal(h.adds(),1);
});
test('K06: tab keyboard listener cannot create or switch tabs outside the POS context', () => {
    const h=scannerFixture(),listener=h.events.find(([type,fn])=>type==='keydown'&&fn.toString().includes('Ctrl+1-9'))[1];let tabs=0;
    h.c.createNewInvoiceTab=()=>tabs++;
    for(const state of ['route','modal','preview','prevented']){
        h.c.isViewActive=()=>state!=='route';h.c.getTopActiveModal=()=>state==='modal'?{}:null;h.c.getActiveInvoicePreview=()=>state==='preview'?{}:null;
        listener({key:'t',ctrlKey:true,altKey:false,shiftKey:false,defaultPrevented:state==='prevented',preventDefault(){}});
    }
    assert.equal(tabs,0);h.c.isViewActive=()=>true;h.c.getTopActiveModal=()=>null;h.c.getActiveInvoicePreview=()=>null;
    listener({key:'t',ctrlKey:true,altKey:false,shiftKey:false,preventDefault(){}});assert.equal(tabs,1);
});
test('K09: actual cart and tab renderers remove missing product references permanently', () => {
    const h=make();h.c.renderCart=h.originals.renderCart;h.c.renderInvoiceTabs=h.originals.renderInvoiceTabs;
    h.c.isViewActive=()=>true;h.run("cart=[{id:'MISSING',name:'gone',qty:1,price:1000}];saveCurrentTabState();validateCartItems()");
    assert.equal(h.run('cart.length'),0);assert.equal(h.run('invoiceTabs[0].cart.length'),0);
    h.c.createNewInvoiceTab();h.c.switchTab(1);assert.equal(h.run('cart.length'),0);
});

test('K13: responsive inventory mapping has nine semantic columns and management still has ten', () => {
    const tables=require('../responsive-tables').definitions;
    assert.deepEqual(tables['inv-stock-history-body'].columns,['date','type','product','quantity','price','total','note','user','actions']);
    assert.equal(tables['inv-stock-history-body'].widths.length,9);assert.equal(tables['mgmt-stock-history-body'].columns.length,10);
});

test('K05: native Space is preserved and navigation cancels a pending numeric callback', () => {
    const h=scannerFixture();assert.equal(h.send(' ').defaultPrevented,undefined);
    for(const key of ['F12','ArrowLeft','Tab']){h.c.resetPosBarcode();h.send('1');h.send(key);h.expire();assert.equal(h.adds(),0)}
});
test('K19: stock Excel/PDF/slips retain legacy type text and neutral slip colors', () => {
    const h=make();h.run("db.stockHistory=[{id:'H',type:'toString',source:'constructor',date:'2026-12-08',productName:'QA',qty:1,price:2,total:2}]");
    let sheet,printed;
    h.c.getFilteredSortedStockHistory=()=>h.run('db.stockHistory');h.c.exportToExcel=data=>sheet=plain(data);
    h.c.openA4PrintWindow=(title,html)=>printed={title,html};
    h.c.exportStockHistoryExcel();assert.equal(sheet[0][1],'toString');
    h.c.exportStockHistoryPDF();assert.match(printed.html,/>toString<\/td>/);assert.doesNotMatch(printed.html,/native code|\[object Object\]/);
    h.c.printStockSlip('H');assert.equal(printed.title,'PHIẾU KHO');assert.match(printed.html,/#64748B/);assert.doesNotMatch(printed.html,/native code|\[object Object\]/);
});
