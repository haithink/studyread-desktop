const assert=require('node:assert/strict');

// A real pointer drag exercises native user-select restrictions; a DOM Range
// alone would succeed even with the pywebview no-selection style installed.
async function selectAnswer(page){
 const rect=await page.evaluate(`(()=>{const p=document.querySelector('.message.assistant .message-body p');p.scrollIntoView({block:'center'});const r=document.createRange();r.selectNodeContents(p);const b=r.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height,text:p.textContent.trim()}})()`);
 const x=rect.x+1,y=rect.y+rect.height/2,end=rect.x+rect.width-1;
 await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
 for(let i=1;i<=8;i++)await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+(end-x)*i/8,y,button:'left',buttons:1});
 await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:end,y,button:'left',clickCount:1});
 const text=await page.evaluate('getSelection().toString().trim()');
 assert.equal(text,rect.text,'mouse dragging selects the visible answer text');
 assert.equal(await page.evaluate("document.getElementById('selection-tools').hidden"),false);
 assert.equal(await page.evaluate('window.studyread.state.pendingSelection.kind'),'assistant');
 return text;
}

async function clickElement(page,id){
 const {x,y}=await page.evaluate(`(()=>{const b=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
 await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
 await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
}
module.exports={selectAnswer,clickElement};
