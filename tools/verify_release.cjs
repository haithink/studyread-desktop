// Verify the packaged executable's actual WebView2, not the development browser.
const {spawn,spawnSync}=require('node:child_process');
const {mkdtemp,rm,writeFile,mkdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {selectAnswer,clickElement}=require('../tests/chat_selection.cjs');
const root=path.resolve(__dirname,'..');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,seconds=30){const end=Date.now()+seconds*1000;while(Date.now()<end){const r=await fn();if(r)return r;await pause(150);}throw new Error('Timeout: '+label);}
async function connect(url){
 const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
 let seq=0;const wait=new Map();const errors=[];
 ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);const p=wait.get(m.id);if(p){wait.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}});
 const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>reject(Error('CDP timeout: '+method)),30000);wait.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
 return {errors,send,close:()=>ws.close(),evaluate:async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}};
}
async function main(){
 const dir=await mkdtemp(path.join(tmpdir(),'studyread-packaged-'));
 const temporary=http.createServer();await new Promise(r=>temporary.listen(0,'127.0.0.1',r));const port=temporary.address().port;await new Promise(r=>temporary.close(r));
 const sample=process.env.STUDYREAD_SAMPLE_PDF;
 assert.ok(sample,'Set STUDYREAD_SAMPLE_PDF to a real PDF for release verification');
 const exe=path.join(root,`dist/v${require('../package.json').version}/StudyRead/StudyRead.exe`);
 const child=spawn(exe,[sample],{cwd:path.dirname(exe),windowsHide:true,stdio:'ignore',env:{...process.env,STUDYREAD_DATA_DIR:dir,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}});
 let page;
 try{
  const target=await until(async()=>{try{const targets=await fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json());return targets.find(t=>t.type==='page'&&t.url.includes('127.0.0.1:'));}catch{return null;}},'packaged WebView2');
  page=await connect(target.webSocketDebuggerUrl);await page.send('Runtime.enable');
  await until(()=>page.evaluate("!!window.studyread&&document.querySelectorAll('.book-card').length===1"),'packaged library');
  assert.equal(await page.evaluate('window.studyread.state.books[0].pages'),739);
  assert.equal(await page.evaluate('typeof pywebview.api.choose_files'),'function');
  await page.evaluate('window.studyread.openBook(window.studyread.state.books[0].id)');
  await page.evaluate("document.getElementById('page-number').value=24;document.getElementById('page-number').dispatchEvent(new Event('change'))");
  await until(()=>page.evaluate("!!document.querySelector('.page[data-page-number=\"24\"] canvas')&&document.querySelector('.page[data-page-number=\"24\"] .textLayer')?.textContent.length>50"),'packaged original PDF page');
  assert.equal(await page.evaluate("window.studyread.mathMarkdown('$$F=ma$$').querySelectorAll('.katex').length"),1);
  await until(()=>page.evaluate("(()=>{const v=window.studyread.viewer,p=v.getPageView(23),w=document.getElementById('pdf-container').clientWidth;return v.currentPageNumber===24&&p.div.offsetWidth<=w&&p.div.offsetWidth>w-65})()"),'mixed-size PDF fit width');
  await page.evaluate("(async()=>{const c=document.createElement('canvas');c.width=180;c.height=80;const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,180,80);ctx.fillStyle='black';ctx.font='24px serif';ctx.fillText('F = ma',20,50);const blob=await new Promise(r=>c.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([blob],'formula.png',{type:'image/png'}));document.getElementById('question').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));})()");
  await until(()=>page.evaluate("document.querySelectorAll('#pasted-images img').length===1"),'native clipboard image handler and preview');
  await page.evaluate("document.querySelector('#pasted-images .remove-image').click()");
  assert.equal(await page.evaluate("document.getElementById('pasted-images').hidden"),true);
  await page.evaluate("document.getElementById('find-toggle').click();document.getElementById('pdf-find').value='mass';document.getElementById('pdf-find').dispatchEvent(new Event('input'))");
  await until(()=>page.evaluate("/^\\d+\\/[1-9]\\d*$/.test(document.getElementById('find-count').textContent)&&!!document.querySelector('.textLayer .highlight.selected')"),'packaged search count agrees with PDF highlights');
  const currentMatch=()=>page.evaluate('window.studyread.viewer.findController.selected');
  const selected=await currentMatch();
  await page.evaluate("document.getElementById('find-next').click()");
  await until(async()=>JSON.stringify(await currentMatch())!==JSON.stringify(selected),'packaged next search match');
  await page.evaluate("document.getElementById('find-prev').click()");
  await until(async()=>JSON.stringify(await currentMatch())===JSON.stringify(selected),'packaged previous search match');
  assert.match(await page.evaluate("document.getElementById('find-count').textContent"),/^\d+\/[1-9]\d*$/);
  await page.evaluate("document.getElementById('pdf-find').value='';document.getElementById('pdf-find').dispatchEvent(new Event('input'))");
  assert.equal(await page.evaluate("document.getElementById('find-count').textContent"),'');
  // Seed an isolated saved answer without calling a personal/paid model.
  const bookId=await page.evaluate('window.studyread.state.book.id');
  const seeded=spawnSync(path.join(root,'.venv/Scripts/python.exe'),['-X','utf8','-c',
   "import sys;from studyread import store,context;s=store.book(sys.argv[1])['current_session'];store.add_message(s,'user','Explain force',context.extract(sys.argv[1],24));store.add_message(s,'assistant','质量保持不变。\\n\\n$$F=ma$$')",bookId],
   {cwd:root,windowsHide:true,encoding:'utf8',env:{...process.env,STUDYREAD_DATA_DIR:dir}});
  assert.equal(seeded.status,0,seeded.stderr);
  await page.evaluate("document.getElementById('session-select').dispatchEvent(new Event('change'))");
  await until(()=>page.evaluate('window.studyread.state.messageRows.length===2'),'saved native answer');
  assert.notEqual(await page.evaluate('getComputedStyle(document.body).userSelect'),'none','native shell enables document selection');
  const quote=await selectAnswer(page);
  await clickElement(page,'selection-copy');
  await until(()=>page.evaluate("document.getElementById('toast').textContent==='已复制所选文字'"),'native copy button');
  const shortcut=async(key,code)=>{
   await page.send('Input.dispatchKeyEvent',{type:'keyDown',key,code:'Key'+key.toUpperCase(),modifiers:2,windowsVirtualKeyCode:code});
   await page.send('Input.dispatchKeyEvent',{type:'keyUp',key,code:'Key'+key.toUpperCase(),modifiers:0,windowsVirtualKeyCode:code});
  };
  const pasteQuestion=async()=>{
   await page.evaluate("document.getElementById('question').value='';document.getElementById('question').focus()");
   await shortcut('v',86);
   await until(async()=>await page.evaluate("document.getElementById('question').value.trim()")===quote,'native clipboard text pasted into question');
  };
  await pasteQuestion();
  const clipboardReset=await page.send('Runtime.evaluate',{expression:"navigator.clipboard.writeText('StudyRead Ctrl+C test sentinel')",awaitPromise:true,userGesture:true});
  assert.ok(!clipboardReset.exceptionDetails,'reset clipboard before independently verifying Ctrl+C');
  await selectAnswer(page);await shortcut('c',67);await pasteQuestion();
  await selectAnswer(page);await clickElement(page,'selection-action');
  assert.equal(await page.evaluate('window.studyread.state.selected.kind'),'assistant');
  assert.equal(await page.evaluate('window.studyread.state.selected.page'),24);
  assert.equal(await page.evaluate('window.studyread.state.selected.text'),quote);
  assert.match(await page.evaluate("document.getElementById('context-label').textContent"),/引用 AI 回答/);
  await clickElement(page,'clear-context');
  assert.equal(await page.evaluate("document.getElementById('context-chip').hidden"),true);
  assert.deepEqual(page.errors,[]);
  await mkdir(path.join(root,'_test_artifacts'),{recursive:true});
  const shot=await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await writeFile(path.join(root,'_test_artifacts/packaged-reader.png'),Buffer.from(shot.data,'base64'));
  console.log('PACKAGED PASS: WebView2, 739-page book, fit width, math, clipboard images, PDF search, native answer mouse selection, copy button, Ctrl+C/Ctrl+V and quoted follow-up');
 } finally{
  page?.close();child.kill();await pause(1000);
  await rm(dir,{recursive:true,force:true,maxRetries:20,retryDelay:250});
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
