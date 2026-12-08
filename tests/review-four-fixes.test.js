const test = require('node:test');
const assert = require('node:assert/strict');
const { make, plain } = require('./audit-harness');

test('R1: All report includes full-return sale dates, without widening history or return filters', () => {
    const h = make();
    h.c.updateMgmtReport = () => {};
    h.c.refreshReportModalContent = () => {};
    h.run(`db.invoices=[];db.returns=[{id:'R',invoiceId:'I',date:'2026-02-01T10:00:00Z',
        difference:100000,returnTotal:100000,deletedInvoice:{id:'I',date:'2026-01-01T10:00:00Z',total:100000}}];`);
    const before = h.run('JSON.stringify(db)');
    for (const prefix of ['mgmt', 'report-modal']) {
        h.c.setDatePreset(prefix, 'all');
        assert.equal(h.fields.get(prefix + '-date-from').value, '2026-01-01');
        assert.equal(h.fields.get(prefix + '-date-to').value, '2026-02-01');
        const actual = h.c.getManagementReportDataForRange(new Date('2026-01-01T00:00:00Z'), new Date('2026-02-01T23:59:59Z')).reconciliation;
        assert.equal(actual.grossSales, 100000);
        assert.equal(actual.refunds, 100000);
        assert.equal(actual.netCash, 0);
        assert.equal(actual.snapshotCount, 1);
    }
    h.c.setDatePreset('returns', 'all');
    assert.equal(h.fields.get('returns-date-from').value, '2026-02-01');
    assert.equal(h.fields.get('returns-date-to').value, '2026-02-01');
    h.run("db.invoices=[{id:'A',date:'2030-06-15T12:00:00Z',total:20000}]");
    h.c.setDatePreset('hist', 'all');
    assert.equal(h.fields.get('hist-date-from').value, '2030-06-15');
    assert.equal(h.fields.get('hist-date-to').value, '2030-06-15');
    h.run('db.invoices=[]');
    assert.equal(h.run('JSON.stringify(db)'), before);
    assert.equal(h.writes.length, 0);
});

test('R2: Undo restores live discount, tender, method, customer, points and note without a write', async () => {
    const h = make();
    h.c.renderInvoiceTabs = h.originals.renderInvoiceTabs;
    h.run("cart=[{...db.products[0],qty:1}];cust={id:'C',name:'Saved customer'};saveCurrentTabState();");
    for (const [id, value] of Object.entries({ 'cart-discount': '5', 'discount-type': 'percent',
        'cart-customer-give': '100.000', 'cart-pay-method': 'CK', 'cart-points-input': '7' })) h.fields.get(id).value = value;
    h.fields.get('cart-use-points').checked = true;
    h.run("window.orderNote='Keep this note'");
    h.c.clearCart();
    h.run("cust=db.custs[0];saveCurrentTabState()");
    await h.c.performUndo();
    assert.equal(h.fields.get('cart-discount').value, '5');
    assert.equal(h.fields.get('discount-type').value, 'percent');
    assert.equal(h.fields.get('cart-customer-give').value, '100.000');
    assert.equal(h.fields.get('cart-pay-method').value, 'CK');
    assert.equal(h.fields.get('cart-use-points').checked, true);
    assert.equal(h.fields.get('cart-points-input').value, '7');
    assert.equal(h.run('window.orderNote'), 'Keep this note');
    assert.equal(h.run('cust.id'), 'C');
    assert.equal(h.run('cart.length'), 1);
    assert.equal(h.writes.length, 0);
    assert.equal(h.run('undoStack.length'), 0);
});

test('R2: Undo into an inactive empty source preserves the other tab and refuses overwriting new items', async () => {
    for (const occupied of [false, true]) {
        const h = make();
        h.run("cart=[{...db.products[0],qty:1}];saveCurrentTabState()");
        h.fields.get('cart-discount').value = '5000';
        h.fields.get('cart-pay-method').value = 'CK';
        h.c.clearCart();
        h.run(`invoiceTabs.push({id:2,cart:[{...db.products[1],qty:2}],cust:null,discount:17,discountType:'percent',payment:{method:'CASH',given:'999'}});
            activeTabId=2;loadTabState(2);${occupied ? 'invoiceTabs[0].cart=[{...db.products[0],qty:9}];' : ''}`);
        const other = h.run('JSON.stringify(invoiceTabs[1])');
        await h.c.performUndo();
        assert.equal(h.run('JSON.stringify(invoiceTabs[1])'), other);
        assert.equal(h.run('cart[0].qty'), 2);
        assert.equal(h.run('invoiceTabs[0].cart[0].qty'), occupied ? 9 : 1);
        assert.equal(h.run('undoStack.length'), occupied ? 1 : 0);
        if (!occupied) {
            h.c.loadTabState(1);
            assert.equal(h.fields.get('cart-discount').value, '5000');
            assert.equal(h.fields.get('cart-pay-method').value, 'CK');
        }
        assert.equal(h.writes.length, 0);
    }
});

test('R3: draft and cart share wholesale pricing and keep overrides, legacy zero and current cart untouched', () => {
    const h = make();
    h.run("db.products=[{id:'P',price:100000,wholesalePrice:80000,minWholesaleQty:10}];db.custs.push({id:'W',customerType:'wholesale'});cart=[{id:'unrelated',qty:1,price:12345}];cust=db.custs[0]");
    const before = h.run('JSON.stringify({db,cart,cust})');
    for (const [items, customer, expected] of [
        [[{id:'P',price:100000,qty:10}], null, 800000],
        [[{id:'P',price:100000,qty:9}], null, 900000],
        [[{id:'P',price:100000,qty:1}], {id:'W'}, 80000],
        [[{id:'P',price:100000,qty:10,customPrice:75000}], null, 750000],
        [[{id:'P',price:100000,qty:10,customLineTotal:721000}], null, 721000],
        [[{price:100000,qty:10,lineTotal:0}], null, 0],
        [[{price:100000,qty:10,total:125000}], null, 125000],
        [[{price:'100000',qty:'2',lineTotal:'40000'}, {price:1,qty:1,total:'20000'}], null, 60000],
        [[{price:100000,qty:1,customPrice:null}], null, 100000]
    ]) {
        assert.equal(h.c.getDraftDisplayTotal({items,customer}), expected);
    }
    assert.equal(h.run('JSON.stringify({db,cart,cust})'), before);
    assert.equal(h.writes.length, 0);
});

test('R4: scheduled backup owns revision until sync; checkout is protected and succeeds after release', async () => {
    const h = make();
    h.c.ntkiot.auth = {};
    h.run("businessDataReady=true;desktopRevision='old';desktopSessionEpoch='epoch';cart=[{...db.products[0],qty:1}];saveCurrentTabState()");
    let release;
    h.c.ntkiot.data.createBackup = () => new Promise(resolve => { release = resolve; });
    const pending = h.c.performBackup({force:true,reason:'scheduled'});
    try {
        assert.equal(h.run('activeDataMutation?.owner'), 'performBackup');
        const before = h.run('JSON.stringify(db)');
        await h.c.directCheckout();
        assert.equal(h.writes.length, 0);
        assert.equal(h.run('JSON.stringify(db)'), before);
        assert.equal(h.run('cart.length'), 1);
    } finally {
        release({ok:true,metadataCommitted:true,revision:'new',sessionEpoch:'epoch',stamp:'2026-02-01T10:00:00Z'});
        await pending;
    }
    assert.equal(h.run('desktopRevision'), 'new');
    assert.equal(h.run('activeDataMutation'), null);
    assert.equal(h.run('db.settings.lastBackupAt'), '2026-02-01T10:00:00Z');
    await h.c.directCheckout();
    assert.equal(h.writes.length, 1);
    assert.equal(h.run('db.invoices.length'), 1);
});

test('R4: automatic backup keeps bootstrap privacy and releases ownership on skipped/error responses', async () => {
    for (const result of [{ok:true,metadataCommitted:true,skipped:true,revision:'new',sessionEpoch:'guest'}, {ok:false}]) {
        const h = make(); h.c.ntkiot.auth = {};
        h.run("businessDataReady=false;db=createLockedData();desktopRevision='old';desktopSessionEpoch='guest'");
        h.c.ntkiot.data.createBackup = async () => result;
        await h.c.performBackup({reason:'startup-due'});
        assert.equal(h.run('activeDataMutation'), null);
        assert.equal(h.run('db.products.length'), 0);
        assert.equal(h.run('desktopRevision'), result.ok ? 'new' : 'old');
        assert.equal(h.writes.length, 0);
    }
    const h = make(); h.c.ntkiot.auth = {};
    h.run('businessDataReady=true');
    h.c.ntkiot.data.createBackup = async () => { throw Error('QA_IO_ERROR'); };
    assert.equal(await h.c.performBackup({reason:'scheduled'}), false);
    assert.equal(h.run('activeDataMutation'), null);
});

test('R4: auth transition waits for backup settlement; no automatic backup starts during transition', async () => {
    const h = make(); h.c.ntkiot.auth = {}; h.run('businessDataReady=true');
    let release, settled = false;
    h.c.ntkiot.data.createBackup = () => new Promise(resolve => { release = resolve; });
    const pending = h.c.performBackup({reason:'scheduled'});
    const wait = h.c.waitForMutationSettlement().then(() => { settled = true; });
    await Promise.resolve();
    const wasSettled = settled;
    release({ok:true,metadataCommitted:true,revision:'new',sessionEpoch:'epoch'});
    await Promise.all([pending, wait]);
    assert.equal(wasSettled, false);
    assert.equal(settled, true);
    h.run('authTransitionPending=true');
    h.c.ntkiot.data.createBackup = () => { throw Error('MUST_NOT_START'); };
    assert.equal(await h.c.performBackup({reason:'scheduled'}), false);
    assert.equal(h.run('backgroundDataJobs.length'), 0);
});

test('N1: automatic backup preserves existing and newly created cart Undo for every completion outcome', async () => {
    for (const outcome of ['error-response', 'exception', 'skipped', 'success']) {
        const h = make();
        h.c.ntkiot.auth = {};
        h.c.renderInvoiceTabs = h.originals.renderInvoiceTabs;
        h.run("businessDataReady=true;desktopRevision='old';desktopSessionEpoch='epoch';cart=[{...db.products[0],qty:1}];saveCurrentTabState();clearCart();cart=[{...db.products[0],qty:2}];saveCurrentTabState()");
        h.fields.get('cart-discount').value = '5000';
        h.fields.get('cart-customer-give').value = '100000';
        h.fields.get('cart-pay-method').value = 'CK';
        const before = h.run('JSON.stringify(db)');
        let resolve, reject;
        h.c.ntkiot.data.createBackup = () => new Promise((yes, no) => { resolve = yes; reject = no; });
        const backup = h.c.performBackup({reason:'scheduled'});
        assert.equal(h.run('activeDataMutation.owner'), 'performBackup');
        assert.equal(h.run('activeDataMutation.committed'), false);
        await h.c.directCheckout();
        assert.equal(h.writes.length, 0);
        h.c.clearCart();
        assert.equal(h.run('undoStack.length'), 2);
        if (outcome === 'exception') reject(Error('QA_ENOSPC'));
        else resolve(outcome === 'error-response' ? {ok:false,code:'ENOSPC'} : {
            ok:true,metadataCommitted:true,skipped:outcome === 'skipped',revision:'new',sessionEpoch:'epoch',stamp:'2026-02-01T10:00:00Z'
        });
        assert.equal(await backup, outcome === 'success');
        assert.equal(h.run('activeDataMutation'), null);
        assert.equal(h.run('undoStack.length'), 2, outcome);
        assert.equal(h.run('cart.length'), 0);
        if (outcome === 'exception' || outcome === 'error-response') {
            assert.equal(h.run('JSON.stringify(db)'), before);
            assert.equal(h.run('desktopRevision'), 'old');
        } else assert.equal(h.run('desktopRevision'), 'new');
        await h.c.performUndo();
        assert.equal(h.run('cart[0].qty'), 2, outcome);
        assert.equal(h.run('undoStack.length'), 1);
        assert.equal(h.fields.get('cart-discount').value, '5000');
        assert.equal(h.fields.get('cart-customer-give').value, '100000');
        assert.equal(h.fields.get('cart-pay-method').value, 'CK');
        assert.equal(h.writes.length, 0);
    }
});

test('N1: ordinary failed mutations retain their original data and Undo rollback behavior', () => {
    const h = make();
    const before = h.run('JSON.stringify(db)');
    h.run("const failedManualBackup=beginDataMutation('performBackup');db.settings.name='Temporary';pushUndo(UNDO_ACTIONS.CLEAR_CART,[]);finishDataMutation(failedManualBackup)");
    assert.equal(h.run('JSON.stringify(db)'), before);
    assert.equal(h.run('undoStack.length'), 0);
    assert.equal(h.run('activeDataMutation'), null);
});

test('N1: backup settlement cannot restore Undo from a previous session', async () => {
    const h = make(); h.c.ntkiot.auth = {}; h.run('businessDataReady=true');
    let resolve;
    h.c.ntkiot.data.createBackup = () => new Promise(yes => { resolve = yes; });
    const backup = h.c.performBackup({reason:'scheduled'});
    h.run("cart=[{...db.products[0],qty:1}];saveCurrentTabState();clearCart();clearSessionUndo()");
    resolve({ok:false,code:'ENOSPC'});
    await backup;
    assert.equal(h.run('undoStack.length'), 0);
    assert.equal(h.run('activeDataMutation'), null);
});
