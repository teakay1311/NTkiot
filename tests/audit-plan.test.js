const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../data-model');
const { DataAuthority } = require('../data-authority');
const { make, plain } = require('./audit-harness');

function authorityFixture() {
    const writes = [];
    const authority = new DataAuthority(async text => writes.push(JSON.parse(text)));
    authority.adopt(JSON.parse(JSON.stringify(model.defaults)));
    authority.userId = authority.data.users[0].id;
    const save = (operation, next, extra = {}) => authority.save({ ...extra, operation, requestId: require('node:crypto').randomUUID(),
        baseRevision: authority.revision, sessionEpoch: authority.epoch, text: JSON.stringify(next) });
    return { authority, writes, save };
}

test('C1/F6: stock-in permits its exact cost and quantity delta, never sibling edits', async () => {
    for (const tamper of [false, true]) {
        const { authority, writes, save } = authorityFixture();
        const next = plain(authority.publicData()), product = next.products[0];
        product.stock += 5; product.cost = 9000;
        next.stockHistory.unshift({ id: 'IN', type: 'in', productId: product.id, productName: product.name,
            date: new Date().toISOString(), qty: 5, price: 9000, total: 45000, user: 'Admin' });
        if (tamper) next.products[1].cost++;
        const result = await save('saveStockIn', next);
        assert.equal(result.committed, !tamper);
        assert.equal(writes.length, tamper ? 0 : 1);
    }
});

test('C2: snapshots never restore child text into selects or the points container', () => {
    const h = make(), fields = h.c.captureSaleFieldState();
    for (const id of ['cart-pay-method', 'discount-type', 'pos-cat', 'cart-points-row']) {
        assert.equal(Object.hasOwn(fields.find(item => item.id === id).props, 'innerText'), false);
    }
});

test('H1: startup preserves both SKU and invalid numeric EAN values without writes', async () => {
    const h = make();
    h.run("db.products=[{id:1,code:'SP-CAPHE-0001'},{id:2,code:'1234567890123'}]");
    const before = h.run('JSON.stringify(db.products)');
    await h.c.validateAllBarcodes();
    assert.equal(h.run('JSON.stringify(db.products)'), before);
    assert.equal(h.writes.length, 0);
});

test('H2: untouched negative stock does not block another inventory adjustment', async () => {
    const h = make();
    h.run("db.products=[{id:1,name:'A',stock:-3},{id:2,name:'B',stock:5}];inventoryCheckData={1:{actualStock:-3,diff:0},2:{actualStock:7,diff:2}}");
    await h.c.saveInventoryCheck();
    assert.equal(h.run('db.products[0].stock'), -3);
    assert.equal(h.run('db.products[1].stock'), 7);
    assert.equal(h.run('db.stockHistory[0].diff'), 2);
    assert.equal(h.c.isStockHistoryOut({ type: 'adjust', diff: -3, qty: 3 }), true);
});

test('H4: select-all and individual deselection share numeric/string/zero identity', () => {
    for (const [body, all, toggle, selected] of [
        ['hist-body', 'toggleAllInvoices', 'toggleInvoiceSelect', 'selectedInvoices'],
        ['returns-body', 'toggleAllReturns', 'toggleReturnSelect', 'selectedReturns']]) {
        const h = make(); h.c.updateBulkDeleteUI = () => {};
        h.fields.get(body).querySelectorAll = () => [{ dataset: { id: '0' }, checked: false }];
        h.c[all]({ checked: true }); h.c[toggle](0);
        assert.equal(h.run(selected + '.size'), 0);
    }
});

test('H6: explicit removal deletes a wholesale line of any size', () => {
    const h = make(); h.run("cart=[{id:1,qty:1500,price:20000}]");
    h.c.removeCartItem(1);
    assert.equal(h.run('cart.length'), 0);
});

test('M3: legacy null totals fall back but genuine zero remains zero', () => {
    const h = make();
    assert.equal(h.c.getReturnDisplayTotals({ returnTotal: null, refundAmount: 40000 }).returnTotal, 40000);
    assert.equal(h.c.getReturnDisplayTotals({ returnTotal: '', refundAmount: 40000 }).returnTotal, 40000);
    assert.equal(h.c.getReturnDisplayTotals({ returnTotal: 0, refundAmount: 40000 }).returnTotal, 0);
});

function editFixture({ stock = 10, used = 0 } = {}) {
    const h = make();
    h.run(`db.products=[{id:'P',name:'A',stock:${stock},price:20000,cost:5000}];
        db.invoices=[{id:'I',date:'2026-01-31T10:00:00Z',staff:'Audit',staffId:'U1',cust:'Khách lẻ',custId:1,
        items:[{id:'P',name:'A',qty:1,price:20000,lineTotal:20000}],subtotal:20000,discount:0,pointsUsed:${used},pointsValue:${used * 1000},total:20000,given:20000,change:0}];
        editingInvoiceId='I';editingInvoiceItems=db.invoices[0].items.map(item=>({...item}));`);
    for (const [id, value] of Object.entries({ 'edit-inv-cust': '1', 'edit-inv-discount': '0', 'edit-inv-note': '', 'edit-inv-given': '20000' })) {
        h.fields.set(id, { value });
    }
    return h;
}

test('C3/F1: a note edit on negative stock does not move stock or money', async () => {
    const h = editFixture({ stock: -2 });
    h.fields.get('edit-inv-note').value = 'Updated';
    await h.c.saveEditInvoice();
    assert.equal(h.run('db.invoices[0].note'), 'Updated');
    assert.equal(h.run('db.products[0].stock'), -2);
    assert.equal(h.run('db.invoices[0].given'), 20000);
});

test('H10/F2: edited totals require real received money and recompute change', async () => {
    const h = editFixture();
    h.run('editingInvoiceItems[0].qty=5;editingInvoiceItems[0].lineTotal=100000');
    await h.c.saveEditInvoice();
    assert.equal(h.run('db.invoices[0].total'), 20000);
    assert.equal(h.writes.length, 0);
    h.fields.get('edit-inv-given').value = '110000';
    await h.c.saveEditInvoice();
    assert.equal(h.run('db.invoices[0].total'), 100000);
    assert.equal(h.run('db.invoices[0].change'), 10000);
    assert.equal(h.run('db.products[0].stock'), 6);
});

test('C4/F3: used points prevent changing the invoice customer before any mutation', async () => {
    const h = editFixture({ used: 50 });
    h.run("db.custs.push({id:'B',name:'B',points:0,totalBuy:0,debt:0})");
    h.fields.get('edit-inv-cust').value = 'B';
    const before = h.run('JSON.stringify(db)');
    await h.c.saveEditInvoice();
    assert.equal(h.run('JSON.stringify(db)'), before);
    assert.equal(h.writes.length, 0);
});

test('H8: selecting a return invoice uses the full identity, not a matching substring', () => {
    const h = make(); h.c.updateReturnRefund = () => {};
    h.run("db.invoices=['1700123456999','123456'].map(id=>({id,date:'2026-01-01T10:00:00Z',cust:'A',items:[{id:1,name:'A',qty:1,price:20000}],subtotal:20000,discount:0,total:20000}))");
    h.c.selectInvoiceForReturn('123456');
    assert.equal(h.run('currentReturnInvoice.id'), '123456');
});

test('H9/F4/F5: returns affect their own period and restore gross sales from one snapshot', () => {
    const h = make();
    h.run("db.users[0].commission=1;db.users[0].baseSalary=5000000;db.invoices=[{id:'I',staffId:'U1',staff:'Audit',date:'2026-01-31T10:00:00Z',total:100000}];db.returns=[{id:'R',invoiceId:'I',sourceStaffId:'U1',staffId:'OTHER',date:'2026-02-01T10:00:00Z',returnTotal:40000,exchangeTotal:0,difference:40000}]");
    const jan = h.c.calculateStaffSalary('U1', new Date('2026-01-01'), new Date('2026-01-31T23:59:59Z'));
    const feb = h.c.calculateStaffSalary('U1', new Date('2026-02-01'), new Date('2026-02-28T23:59:59Z'));
    assert.equal(jan.revenue, 100000); assert.equal(jan.commission, 1000);
    assert.equal(feb.revenue, -40000); assert.equal(feb.commission, 0); assert.equal(feb.total, 5000000);
    h.run("db.returns=[{id:'R',invoiceId:'I',sourceStaffId:'U1',date:'2026-02-01T10:00:00Z',returnTotal:100000,exchangeTotal:120000,difference:-20000,deletedInvoice:db.invoices[0]}];db.invoices=[]");
    assert.equal(h.c.calculateStaffSalary('U1', new Date('2026-01-01'), new Date('2026-03-01')).revenue, 120000);
});

test('M1: payment, points and note remain isolated between invoice tabs', () => {
    const h = make();
    h.run("invoiceTabs=[{id:1,cart:[],cust:null},{id:2,cart:[],cust:null}];activeTabId=1;cart=[];returnItems=[];exchangeItems=[]");
    h.fields.get('cart-pay-method').value = 'CK';
    h.fields.get('cart-customer-give').value = '150000';
    h.fields.get('cart-use-points').checked = true;
    h.fields.get('cart-points-input').value = '7';
    h.run("window.orderNote='First'"); h.c.switchTab(2);
    assert.equal(h.fields.get('cart-customer-give').value, '');
    h.c.switchTab(1);
    assert.equal(h.fields.get('cart-customer-give').value, '150000');
    assert.equal(h.fields.get('cart-pay-method').value, 'CK');
    assert.equal(h.fields.get('cart-points-input').value, '7');
    assert.equal(h.run('window.orderNote'), 'First');
});

const { makeMain } = require('./audit-harness');
const mainFixture = (extra = {}) => {
    const data = plain(model.defaults); data.settings.autoBackup = false;
    data.settings.bank = 'PRIVATE-BANK'; data.settings.qr = 'PRIVATE-QR';
    return makeMain({ files: { '/ram/data.json': JSON.stringify(data) }, ...extra });
};
const channel = (h, name, payload) => h.handlers.get('ntkiot:' + name)(h.event, payload);
const signIn = h => channel(h, 'auth-login', { username: 'admin', password: '123' });

test('M7: guests receive only bootstrap settings and cannot read any backup endpoint', async () => {
    const h = mainFixture(), loaded = await channel(h, 'data-load-primary');
    assert.equal(loaded.data, null); assert.equal(loaded.actor, null);
    assert.equal(JSON.stringify(loaded).includes('PRIVATE-'), false);
    for (const name of ['data-load-bak','backup-list','backup-read']) {
        const result = await channel(h, name, { id: 'backup_test.json' });
        assert.equal(result.ok, false); assert.equal(result.code, 'AUTH_REQUIRED');
    }
    const session = await signIn(h);
    assert.equal(session.data.settings.bank, 'PRIVATE-BANK');
    assert.ok(session.data.products.length);
    assert.ok(session.data.users.every(user => !('pass' in user) && !('passwordHash' in user)));
    assert.equal((await channel(h, 'auth-logout')).data, null);
});

test('M4/M7: automatic backup commits only its metadata and skips a second not-due request', async () => {
    const data = plain(model.defaults);
    Object.assign(data.settings, { autoBackup: true, backupInterval: 'daily', timeOverrideEnabled: true, timeOffset: 86400000 });
    const h = makeMain({ files: { '/ram/data.json': JSON.stringify(data) } });
    await channel(h, 'data-load-primary');
    const result = await channel(h, 'backup-create', { reason: 'startup-due' });
    assert.equal(result.ok, true); assert.equal(result.metadataCommitted, true);
    assert.equal(result.actor, null); assert.equal(result.data, undefined);
    const saved = JSON.parse(h.files.get('/ram/data.json'));
    assert.ok(Math.abs(new Date(saved.settings.lastBackupAt) - Date.now() - 86400000) < 2000);
    const count = h.operations.length;
    assert.equal((await channel(h, 'backup-create', { reason: 'scheduled' })).skipped, true);
    assert.equal(h.operations.length, count);
});

test('H13: print pipeline isolates the document and carries paper, printer and cancellation', async () => {
    const windows = [], calls = [];
    class PrintWindow {
        constructor(options) {
            this.options = options; windows.push(this);
            this.webContents = { setWindowOpenHandler() {}, on() {}, session: { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {} } },
                executeJavaScript: async () => 500, print: (opts, callback) => { calls.push(opts); callback(false, 'cancelled'); } };
        }
        async loadURL(url) { this.url = url; }
        isDestroyed() { return !!this.destroyed; }
        destroy() { this.destroyed = true; }
        static getAllWindows() { return []; }
    }
    const h = mainFixture({ BrowserWindow: PrintWindow });
    const payload = { kind: 'receipt', html: '<html><head></head><body>invoice</body></html>', paper: { widthMm: 58 }, printer: 'QA-printer', silent: true };
    assert.equal((await channel(h, 'print', payload)).ok, false);
    assert.equal(windows.length, 0);
    await signIn(h);
    const result = await channel(h, 'print', payload);
    assert.equal(result.ok, false); assert.equal(result.canceled, true);
    assert.equal(windows.length, 1); assert.equal(windows[0].destroyed, true);
    assert.equal(windows[0].options.webPreferences.nodeIntegration, false);
    assert.ok(windows[0].url.includes('Content-Security-Policy'));
    assert.equal(calls[0].pageSize.width, 58000);
    assert.equal(calls[0].deviceName, 'QA-printer'); assert.equal(calls[0].silent, true);
});

test('H12: saving shortcuts preserves an unrelated dirty store field', () => {
    const h = make(); h.c.markSettingsBaseline();
    h.fields.get('set-name').value = 'Unsaved store';
    h.c.markSettingsBaseline(['shortcuts']);
    assert.equal(h.run('settingsDirty'), true);
    assert.notEqual(JSON.parse(h.run('settingsSavedFingerprint')).name, 'Unsaved store');
});

test('H13: all supported label layouts have fitted columns and nonnegative margins; individual 100x50 works', () => {
    for (const paperWidth of [60,80,110]) for (const columns of [1,2,3]) for (const gap of [0,1,2,3]) for (const size of ['30x20','35x22','40x25','50x30','60x40','100x50']) {
        if (Number(size.split('x')[0]) > paperWidth) { assert.throws(() => model.labelLayout({ paperWidth, columns, gap, size })); continue; }
        const result = model.labelLayout({ paperWidth, columns, gap, size });
        assert.ok(result.marginLeftMM >= 0);
        assert.ok(result.columnsPerRow * result.labelWidthMM + (result.columnsPerRow - 1) * result.gapMM <= paperWidth);
        assert.equal(result.gapMM, gap);
    }
    assert.deepEqual([model.labelLayout({size:'100x50',individual:true}).paperWidthMM, model.labelLayout({size:'100x50',individual:true}).labelHeightMM], [100,50]);
});

test('M6: Undo restores only the empty source tab once and never writes a local cart to disk', async () => {
    const h = make();
    h.run("cart=[{id:db.products[0].id,name:'A',qty:2,price:1000}];saveCurrentTabState();");
    h.c.clearCart();
    assert.equal(h.run('undoStack.length'), 1);
    await h.c.performUndo();
    assert.equal(h.run('cart[0].qty'), 2); assert.equal(h.run('undoStack.length'), 0);
    assert.equal(h.writes.length, 0);
});

test('C5: malformed history numbers and category/shortcut structures are rejected before restore', () => {
    for (const change of [d => d.stockHistory.push({id:'H',type:'in',qty:'<img src=x onerror=alert(1)>'}),
        d => d.categories.push({ name: 'wrong' }), d => d.settings.shortcuts = {pay:{name:'wrong'}}]) {
        const data = plain(model.defaults); change(data);
        assert.throws(() => model.normalize(data));
    }
});

test('H14: inline PO price updates its one history record, catalog cost and unpaid supplier debt together', async () => {
    const h = make();
    h.run("db.products=[{id:'P',name:'A',price:500,cost:100,stock:2}];db.suppliers=[{id:'S',name:'N',debt:200}];db.purchaseOrders=[{id:'PO',code:'PN',supplierId:'S',isPaid:false,totalAmount:200,items:[{productId:'P',qty:2,price:100,total:200}]}];db.stockHistory=[{id:'H',type:'in',purchaseOrderId:'PO',productId:'P',qty:2,price:100,total:200}];");
    await h.c.updatePOItemPrice('PO',0,'300');
    assert.deepEqual(plain(h.run('[db.products[0].cost,db.purchaseOrders[0].totalAmount,db.stockHistory[0].total,db.suppliers[0].debt]')), [300,600,600,600]);
    assert.equal(h.writes.length, 1);
});

test('C6/H3: global and navigation payment shortcuts never submit a hidden POS cart', () => {
    const h = make(); let sales = 0; h.c.directCheckout = () => sales++;
    h.c.isViewActive = () => false;
    const event = { key: 'F4', target: { tagName:'DIV' }, preventDefault(){}, stopPropagation(){} };
    h.c.handleGlobalShortcuts(event); h.c.handleKeyboardNav(event);
    h.c.processGlobalBarcode('SP001');
    assert.equal(sales, 0); assert.equal(h.run('cart.length'), 0);
});

test('H7: linked exchange uses its modal list and preserves a separate POS exchange cart', async () => {
    const h = editFixture();
    h.run("db.products.push({id:'E',name:'Exchange',price:30000,cost:10000,stock:5});currentReturnInvoice=db.invoices[0];modalExchangeItems=[{id:'E',name:'Exchange',price:30000,qty:1,total:30000}];exchangeItems=[{id:'P',name:'POS only',price:20000,qty:99}];");
    h.fields.set('return-item-P', {checked:true}); h.fields.set('return-qty-P', {value:'1',max:'1'});
    h.fields.get('return-reason').value='exchange';
    await h.c.processReturn();
    assert.equal(h.run('db.returns[0].exchangeItems[0].id'), 'E');
    assert.equal(h.run('db.returns[0].difference'), -10000);
    assert.deepEqual(plain(h.run('db.products.map(p=>p.stock)')), [11,4]);
    assert.equal(h.run('exchangeItems[0].qty'), 99);
    assert.equal(h.writes.length, 1);
});

test('M6: stock bulk deletion validates the visible inventory view rather than another view filter', async () => {
    const h=make();
    h.run("db.stockHistory=[{id:'H',type:'in',productId:db.products[0].id,qty:1,price:1000,total:1000,note:'manual'}];stockSelectionView='inventory';selectedStockEntries.add('H');");
    h.c.getFilteredSortedStockHistory = view => view === 'inventory' ? h.run('db.stockHistory') : [];
    await h.c.confirmBulkDeleteStockEntries();
    assert.equal(h.run('db.stockHistory.length'),0); assert.equal(h.writes.length,1);
});

test('M6: unknown uninstall commit keeps the pending snapshot and blocks cache deletion/reload', async () => {
    const h=make(); h.run("db.settings.name='Previous store';");
    h.storage.set('orderDrafts','retained');
    h.c.saveMutationNow=async token=>{token.state='Blocked';h.run("saveBlockedReason='UNKNOWN_COMMIT'");return false;};
    await h.c.uninstallAppSettings();
    assert.notEqual(h.run('db.settings.name'),'Previous store');
    assert.equal(h.run('activeDataMutation.state'),'Blocked');
    assert.equal(h.storage.get('orderDrafts'),'retained');
    assert.equal(h.timers.some(timer=>timer.ms===1500),false);
});

test('H11: manager can change their ordinary profile but cannot change salary, commission or role', async () => {
    const {authority,save}=authorityFixture();
    const data=plain(authority.data);data.users.push({id:'M',user:'manager',pass:'fixture',name:'Manager',role:'manager',baseSalary:1000,commission:1});authority.adopt(data);authority.userId='M';
    let next=plain(authority.publicData());next.users.find(user=>user.id==='M').phone='0900000000';
    assert.equal((await save('saveUser',next,{accountChange:{kind:'edit',targetId:'M'}})).committed,true);
    for(const [field,value] of [['baseSalary',2000],['commission',10],['role','admin']]){
        next=plain(authority.publicData());next.users.find(user=>user.id==='M')[field]=value;
        assert.equal((await save('saveUser',next,{accountChange:{kind:'edit',targetId:'M'}})).committed,false,field);
    }
});

test('M4: navigating a calendar from day 31 does not skip February and all includes future records', () => {
    const h=make();h.c.renderCalendar=()=>{};
    h.run("calendarState.hist={currentMonth:new Date(2026,0,31)};");h.c.navigateCalendar('hist',1);
    assert.equal(h.run('calendarState.hist.currentMonth.getMonth()'),1);
    assert.equal(h.run('calendarState.hist.currentMonth.getDate()'),1);
    h.run("db.invoices=[{id:'old',date:'1965-02-03T12:00:00Z'},{id:'future',date:'2030-06-15T12:00:00Z'}]");
    h.c.setDatePreset('hist','all');
    assert.equal(h.fields.get('hist-date-from').value,'1965-02-03');
    assert.equal(h.fields.get('hist-date-to').value,'2030-06-15');
});

test('M5: draft display follows custom totals, discount, available points and rounding', () => {
    const h=make();h.run("db.settings.pointsEnabled=true;db.settings.pointsValue=1000;db.custs.push({id:'C',name:'A',points:3,debt:0,totalBuy:0});");
    assert.equal(h.c.getDraftDisplayTotal({items:[{price:20000,qty:2,customLineTotal:35500}],discount:10,discountType:'percent',customer:{id:'C'},payment:{usePoints:true,points:'10'}}),29000);
    assert.equal(h.c.getDraftDisplayTotal({items:[{price:20000,qty:2,customLineTotal:0}],discount:0}),0);
});

test('C5: restored shortcut text is escaped in both quick-return payment button states', async () => {
    const h=make();h.run("db.settings.shortcuts.pay='<img src=x onerror=alert(1)>';cart=[{...db.products[0],qty:1}];");
    h.fields.set('btn-payment',{innerHTML:'',style:{}});
    h.c.updateQuickReturnUI(false);
    assert.ok(h.fields.get('btn-payment').innerHTML.includes('&lt;img'));
    assert.equal(h.fields.get('btn-payment').innerHTML.includes('<img'),false);
    h.run('isQuickReturnMode=true');
    await h.c.processQuickReturn();
    assert.equal(h.run('db.returns.length'),1);
    assert.ok(h.fields.get('btn-payment').innerHTML.includes('&lt;img'));
    assert.equal(h.fields.get('btn-payment').innerHTML.includes('<img'),false);
});

test('M7: legacy invoice draft migration is idempotent and retains malformed source entries', () => {
    const data=plain(model.defaults), legacy=[{id:7,name:'Saved',cart:[{id:1,name:'A',price:20000,qty:2,customLineTotal:35000}],discount:1000}, {id:8,cart:'malformed'}];
    const original=JSON.stringify(data), stamp='2026-01-01T10:00:00Z';
    const first=model.mergeLegacyInvoiceDrafts(data,legacy,stamp);
    assert.equal(first.changed,true);assert.equal(first.clear,false);
    assert.equal(first.data.drafts.invoices[0].id,'DRAFT-legacy-7');
    assert.equal(first.data.drafts.invoices[0].data.items[0].customLineTotal,35000);
    assert.equal(JSON.stringify(data),original);
    const again=model.mergeLegacyInvoiceDrafts(first.data,legacy,stamp);
    assert.equal(again.changed,false);assert.equal(again.data.drafts.invoices.length,1);
});

test('M7: main clears a legacy draft cache only after a successful durable migration', async () => {
    for(const fail of [false,true]){
        const data=plain(model.defaults);data.users[0].code='NV001';data.settings.autoBackup=false;
        const legacy=JSON.stringify([{id:'D',cart:[{id:1,name:'A',price:1000,qty:1}]}]);let cleared=false;
        const h=makeMain({files:{'/ram/data.json':JSON.stringify(data)},...(fail?{failRename:'/ram/data.json'}:{}),executeJavaScript:async code=>{
            if(code==="localStorage.getItem('orderDrafts')")return legacy;
            if(code.includes("localStorage.removeItem('orderDrafts')")){cleared=true;return;}
            return null;
        }});
        await channel(h,'data-load-primary');
        assert.equal(cleared,!fail);
        assert.equal(JSON.parse(h.files.get('/ram/data.json')).drafts.invoices.length,fail?0:1);
    }
});
