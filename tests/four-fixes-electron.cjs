// Focused acceptance for the four reviewed defects. All persistence stays in a new QA profile.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const keys = ['userData', 'sessionData', 'downloads', 'crashDumps', 'logs'];
if (!process.argv.includes('--child')) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ntkiot-four-acceptance-'));
    for (const key of keys) fs.mkdirSync(path.join(out, key));
    const data = JSON.parse(JSON.stringify(require('../data-model').defaults));
    data.products = [{id:'P',code:'QA-P',name:'QA product',price:100000,wholesalePrice:80000,minWholesaleQty:10,cost:60000,stock:20,cat:'QA'}];
    data.categories = ['QA'];
    data.users = [{id:1,user:'qa',pass:'fixture-only',name:'QA Admin',code:'QA001',role:'admin'}];
    Object.assign(data.settings, {autoBackup:false,autoPrint:false,sound:false,pointsEnabled:false,disableLogin:false});
    fs.writeFileSync(path.join(out, 'userData', 'data.json'), JSON.stringify(data));
    fs.writeFileSync('/tmp/ntkiot-four-acceptance-dir', out);
    console.log('QA directory:', out);
    const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
    const child = require('node:child_process').spawnSync(require('electron'), [__filename, '--child', out],
        {cwd:root,env,stdio:'inherit',timeout:60000,killSignal:'SIGKILL'});
    if (child.error) console.error(child.error);
    process.exitCode = child.status === 0 ? 0 : 1;
} else {
    const {app, BrowserWindow} = require('electron');
    const out = fs.realpathSync(process.argv[process.argv.indexOf('--child') + 1]);
    assert.ok(out.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    for (const key of keys.filter(key => key !== 'logs')) app.setPath(key, path.join(out, key));
    app.setAppLogsPath(path.join(out, 'logs'));
    app.setAppPath(root);
    const errors = [], prints = [];
    app.on('web-contents-created', (_event, wc) => {
        wc.print = (options, callback) => { prints.push(options); callback(true); };
        wc.getPrintersAsync = async () => [];
        wc.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    });
    require('../main');
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    app.whenReady().then(async () => {
        let release;
        try {
            const win = BrowserWindow.getAllWindows()[0];
            const run = code => win.webContents.executeJavaScript(code);
            const capture = async name => {
                await delay(500);
                fs.writeFileSync(path.join(out, name), (await win.webContents.capturePage()).toPNG());
            };
            for (let i=0;i<300;i++) {
                if (!win.webContents.isLoading() && await run("typeof dataLoadStatus!=='undefined'&&dataLoadStatus==='primary'")) break;
                await delay(20);
            }
            const results = {guestProducts:await run('db.products.length')};
            assert.equal(results.guestProducts, 0);
            assert.equal(await run("(async()=>{window.confirm=()=>true;$('log-u').value='qa';$('log-p').value='fixture-only';await login();return getCurrentUserRecord()?.role;})()"), 'admin');
            results.report = await run(`(async()=>{
                getAppDate=()=>new Date('2026-01-01T10:00:00Z');addCart('P');await directCheckout();
                const id=db.invoices[0].id;getAppDate=()=>new Date('2026-02-01T10:00:00Z');
                openReturnModal();selectInvoiceForReturn(id);$('return-item-P').checked=true;
                $('return-qty-P').value='1';$('return-reason').value='other';await processReturn();
                return {invoices:db.invoices.length,returns:db.returns.length,stock:db.products[0].stock};
            })()`);
            await delay(250);
            Object.assign(results.report, await run(`(()=>{
                document.querySelectorAll('iframe').forEach(frame=>frame.style.display='none');
                router('management');renderMgmtTab('reports');setDatePreset('mgmt','all');
                $('mgmt-reconciliation').scrollIntoView({block:'center'});
                return {from:$('mgmt-date-from').value,to:$('mgmt-date-to').value,
                    reconciliation:getManagementReportDataForRange(parseLocalDateInput($('mgmt-date-from').value),parseLocalDateInput($('mgmt-date-to').value,true)).reconciliation};
            })()`));
            assert.deepEqual([results.report.from,results.report.to], ['2026-01-01','2026-02-01']);
            assert.deepEqual([results.report.invoices,results.report.returns,results.report.stock], [0,1,20]);
            assert.deepEqual([results.report.reconciliation.grossSales,results.report.reconciliation.refunds,results.report.reconciliation.netCash], [100000,100000,0]);
            await capture('report-after.png');
            const primary = path.join(app.getPath('userData'), 'data.json');
            const beforeUndoDisk = fs.readFileSync(primary, 'utf8');
            results.undo = {before:await run(`(()=>{
                router('pos');addCart('P');$('cart-discount').value='5000';$('cart-discount').dispatchEvent(new Event('input',{bubbles:true}));updateCartTotal();
                $('cart-customer-give').value='100000';$('cart-customer-give').dispatchEvent(new Event('input',{bubbles:true}));
                $('cart-pay-method').value='CK';$('cart-pay-method').dispatchEvent(new Event('change',{bubbles:true}));
                window.qaPaymentState=()=>({discount:parseNonNegativeMoneyInput($('cart-discount').value),given:parseNonNegativeMoneyInput($('cart-customer-give').value),method:$('cart-pay-method').value,total:$('cart-total').innerText});
                return qaPaymentState();
            })()`)};
            await capture('undo-before.png');
            results.undo.after = await run('(async()=>{clearCart();await performUndo();return qaPaymentState();})()');
            assert.deepEqual(results.undo.after, results.undo.before);
            assert.equal(results.undo.after.discount, 5000);
            assert.equal(results.undo.after.given, 100000);
            assert.equal(results.undo.after.method, 'CK');
            assert.equal(results.undo.after.total, '95.000 ₫');
            results.undo.diskUnchanged = fs.readFileSync(primary,'utf8') === beforeUndoDisk;
            assert.equal(results.undo.diskUnchanged, true);
            await capture('undo-after.png');
            results.draft = await run(`(async()=>{
                clearCart();$('cart-discount').value='0';$('cart-customer-give').value='';$('cart-pay-method').value='CASH';addCart('P');upQtyMan('P',10);
                const subtotal=getCartSubtotalValue(),id=await saveCartAsDraft();
                const draft=db.drafts.invoices.find(record=>sameStoredId(record.id,id));
                clearCart();loadInvoiceDraftFromModal(id);
                const loadedSubtotal=getCartSubtotalValue();openInvoiceDraftsModal();toggleDraftExpand(id);
                return {subtotal,loadedSubtotal,displayedTotal:getDraftDisplayTotal(draft.data),text:$('drafts-modal-list').innerText,data:draft.data};
            })()`);
            assert.deepEqual([results.draft.subtotal,results.draft.loadedSubtotal,results.draft.displayedTotal], [800000,800000,800000]);
            assert.ok(results.draft.text.includes('800.000'));
            assert.ok(results.draft.text.includes('80.000'));
            await capture('draft-after.png');
            await run("(async()=>{closeModal('drafts-modal');router('settings');loadSets();$('set-backup').checked=true;$('set-backup-interval').value='daily';await saveSets();router('pos');})()");
            const rename = fs.promises.rename;
            let armed = true, entered;
            const gate = new Promise(resolve => { release=resolve; });
            const atGate = new Promise(resolve => { entered=resolve; });
            fs.promises.rename = async (from,to) => {
                if (armed && to === primary) { armed=false;entered();await gate; }
                return rename.call(fs.promises,from,to);
            };
            await run("window.qaBackup=performBackup({force:true,reason:'scheduled'});true");
            await Promise.race([atGate,new Promise((_,reject)=>setTimeout(()=>reject(Error('Backup gate not reached')),5000))]);
            results.backup = await run("({owner:activeDataMutation?.owner,revision:desktopRevision})");
            assert.equal(results.backup.owner, 'performBackup');
            results.backup.during = await run(`(async()=>{
                await directCheckout();return {invoices:db.invoices.length,stock:db.products[0].stock,items:cart.length,qty:cart[0]?.qty};
            })()`);
            assert.deepEqual(results.backup.during, {invoices:0,stock:20,items:1,qty:10});
            release();
            results.backup.completed = await run('(async()=>{return await qaBackup;})()');
            fs.promises.rename = rename;
            assert.equal(results.backup.completed, true);
            await run('window.qaCheckout=directCheckout();window.qaCheckoutId=activeDataMutation?.requestId;true');
            results.backup.after = await run(`(async()=>{
                await qaCheckout;return {receipt:await desktop.data.getCommitStatus(qaCheckoutId),invoices:db.invoices.length,
                    returns:db.returns.length,stock:db.products[0].stock,cart:cart.length,revision:desktopRevision,owner:activeDataMutation?.owner||null};
            })()`);
            const persisted = JSON.parse(fs.readFileSync(primary,'utf8'));
            results.backup.disk = {invoices:persisted.invoices.length,returns:persisted.returns.length,stock:persisted.products[0].stock,total:persisted.invoices[0]?.total,drafts:persisted.drafts.invoices.length};
            assert.equal(results.backup.after.receipt.committed, true);
            assert.equal(results.backup.after.owner, null);
            // Successful checkout consumes its linked draft, as in the existing workflow.
            assert.deepEqual(results.backup.disk,{invoices:1,returns:1,stock:10,total:800000,drafts:0});
            assert.equal(results.backup.after.cart,0);
            assert.notEqual(results.backup.after.revision, results.backup.revision);
            results.paths = Object.fromEntries(keys.map(key=>[key,app.getPath(key)]));
            results.driverCalls = prints.length;
            results.consoleErrors = errors;
            assert.equal(errors.length, 0);
            results.passed = true;
            fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2));
            console.log(JSON.stringify(results,null,2));
            app.exit(0);
        } catch (error) {
            release?.();
            fs.writeFileSync(path.join(out,'failure.txt'),error.stack);
            console.error(error.stack);
            app.exit(1);
        }
    });
}
