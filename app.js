const $=s=>document.querySelector(s), main=$('main'), modalBox=$('#modal')
const db=Object.fromEntries(BANK.map(q=>[q.id,q]))
const chapters=[...new Set(BANK.map(q=>q.chapterTitle))]
const types=['单选题','多选题','判断题','简答题']
const labels=['未标记','掌握','不熟','做错']
let storageKey='cc.guest', state=JSON.parse(localStorage.getItem(storageKey))||{version:1,marks:{},round:null,history:[]}
let mode=0,filter=0,view=null
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function save(){localStorage.setItem(storageKey,JSON.stringify(state));window.saveCloud?.()}
const pending=id=>state.marks[id]>=2
const filled=id=>!!view.answers[id]?.trim()
const bankIds=list=>list.map(q=>q.id)
const review=(m=0)=>bankIds(BANK).filter(id=>m?state.marks[id]===m:pending(id))
const btn=(text,action,cls='',disabled=false)=>`<button class="${cls}" onclick="${action}" ${disabled?'disabled':''}>${text}</button>`
const ico=d=>`<svg class="icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`
function popup(title,content){
 modalBox.innerHTML=`<div class="row"><h2>${title}</h2>${btn('关闭','modalBox.close()','link')}</div>${content}`
 if(!modalBox.open)modalBox.showModal()
}
function notes(c){
 window.open('index.html?chapter='+c,'_blank','popup,width=860,height=900,noopener')
}
function readNotes(c){
 $('header').hidden=true
 document.title=chapters[c-1]+' · 知识点'
 main.innerHTML=`<section class="note"><div class="row"><select aria-label="切换章节" onchange="location.search='?chapter='+this.value">${chapters.map((t,i)=>`<option value="${i+1}" ${i+1===c?'selected':''}>第 ${i+1} 章　${t}</option>`).join('')}</select>${btn('关闭窗口','window.close()')}</div>${NOTES[c].map((src,i)=>`<a href="${src}" target="_blank"><img src="${src}" alt="${chapters[c-1]}知识点 第${i+1}页"></a>`).join('')}</section>`
}
function home(){
 view=null
 const r=state.round, count=review().length
 main.innerHTML=`<section class="hero"><small>云计算技术　/　期末复习</small><h1>选择练习内容</h1><p>9 个章节　 ·　4 种题型　 ·　82 道题</p></section>
 ${r?`<div class="panel row" style="margin-bottom:18px"><div><small>${r.done?'最近交卷':'正在练习'}</small><h3>${esc(r.title)} · ${r.ids.length} 题</h3></div>${btn(r.done?'查看解析':'继续练习','openRound(state.round)','primary')}</div>`:''}
 <div class="layout"><section class="panel"><nav class="tabs">${['按专项练','按题型练'].map((t,i)=>btn(t,'mode='+i+';home()',mode===i?'active':'')).join('')}</nav>
 ${(mode?types:chapters).map((t,i)=>`<div class="row unit"><span class="num">${String(i+1).padStart(2,'0')}</span><b>${t}</b><small>${group(i).length} 题</small>${btn(mode?'各章知识点':'知识点 ↗','notes('+(mode?1:i+1)+')','link')}${btn('开始练习','choose('+i+')')}</div>`).join('')}</section>
 <aside><section class="panel"><h2>${ico('M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3q2 0 4-3m4-6q2-3 4-3h3m-3-3 3 3-3 3')}全库随机抽题</h2>
 <form onsubmit="event.preventDefault();draw(+this.elements.amount.value)"><label class="row">抽取题数<input name="amount" type="number" required min="1" max="82" value="10"></label><div class="actions space">${[5,10,20,82].map(n=>`<button type="button" onclick="this.form.elements.amount.value=${n}">${n===82?'全部':n+' 题'}</button>`).join('')}</div><button class="full primary space">随机开练　→</button></form></section>
 <section class="panel"><h2>${ico('M6 3h12v18l-6-4-6 4z')}待复习</h2>
 ${[3,2].map(m=>`<div class="row"><span>${labels[m]}　${review(m).length} 题</span>${btn('单独练习','redo('+m+')','link',!review(m).length)}</div>`).join('')}
 ${btn('练习待复习题（'+count+'）','redo()','full space',!count)}</section>
 <section class="panel row"><b>交卷记录</b>${btn(state.history.length+' 次　›','records()','link',!state.history.length)}</section></aside></div>`
}
function group(i){return bankIds(BANK.filter(q=>mode?q.type===types[i]:q.chapter===i+1))}
function choose(i){start(group(i),(mode?types:chapters)[i])}
function shuffled(ids){
 const a=ids.slice()
 for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}
 if(a.length>1&&a.every((id,i)=>id===ids[i]))a.push(a.shift())
 return a
}
function draw(n){if(Number.isInteger(n)&&n>=1&&n<=82)start(shuffled(bankIds(BANK)).slice(0,n),'全库随机抽题')}
function redo(m=0){start(review(m),m?labels[m]+'题':'待复习题')}
function start(ids,title){
 if(!ids.length)return
 if(state.round&&!state.round.done&&Object.values(state.round.answers).some(x=>x.trim())){
  popup('替换未交卷的练习？','<p>开始新一轮会清空当前未交卷的作答。已交卷的记录和标记会保留。</p><button class="primary full" id="replace">确认开始</button>')
  $('#replace').onclick=()=>begin(ids,title)
 }else begin(ids,title)
}
function begin(ids,title){
 modalBox.close()
 state.round={ids,title,answers:{},done:false}
 save();openRound(state.round)
}
function records(){
 popup('交卷记录',state.history.map((r,i)=>btn(esc(r.title)+' · '+r.ids.length+' 题<br><small>'+new Date(r.time).toLocaleString()+'</small>','openRound(state.history['+i+'])','full')).join(''))
}
function openRound(r){
 modalBox.close();view=r;filter=0;render();scrollTo(0,0)
}
function render(){
 main.innerHTML=`<div class="row title"><h2>${esc(view.title)} <small>共 ${view.ids.length} 题</small></h2>${btn('← 返回选题','home()','link')}</div><div class="layout"><section id="questions"></section><div class="panel sticky"></div></div>`
 showList();card()
}
function visible(id){return filter===0||(filter===1?!filled(id):pending(id))}
function showList(){
 $('#questions').innerHTML=view.ids.map((id,i)=>visible(id)?question(id,i):'').join('')||'<div class="panel">没有符合条件的题目。</div>'
}
function question(id,i){
 const q=db[id],a=view.answers[id]||'',judge=q.type==='判断题',essay=Array.isArray(q.answer)
 const ans=essay?(view.done?`<pre>${esc(a||'未作答')}</pre>`:`<textarea aria-label="第${i+1}题作答" placeholder="在这里输入答题要点…" oninput="answer('${id}',this.value)">${esc(a)}</textarea>`):
 (judge?['正确','错误']:q.options).map((t,j)=>{
 const key=judge?t:String.fromCharCode(65+j)
 return btn((judge?'':'<span>'+key+'</span>')+esc(t),`answer('${id}','${key}')`,'choice '+(a.includes(key)?'active':''),view.done)
 }).join('')
 const result=!filled(id)?'未作答':essay?'对照自评':a===q.answer?'回答正确':'回答错误'
 return `<article class="panel" id="q${id}"><div class="row"><small>第 ${i+1} 题　·　${q.type}　·　第 ${q.chapter} 章</small>${btn('本章知识点 ↗','notes('+q.chapter+')','link')}</div>
 <h3>${esc(q.question)}</h3>${ans}
 ${view.done?`<div class="feedback"><div class="row"><b class="${['回答错误','未作答'].includes(result)?'bad':''}">${result}${a&&!essay?' · 你的答案 '+esc(a):''}</b><small>复习资料第 ${q.page} 页</small></div>
 <div class="ref space"><b>参考答案</b>${[].concat(q.answerDisplay).map((v,j)=>'<p>'+(essay?j+1+'．':'')+esc(v)+'</p>').join('')}</div>
 <h4>详细解析</h4>${q.explanation.map(v=>'<p>'+esc(v)+'</p>').join('')}<h4>易错点</h4>${esc(q.pitfall)}<h4>重难点</h4>${esc(q.focus)}
 <div class="actions space">${[1,2,3].map(m=>btn(labels[m],`mark('${id}',${m})`,state.marks[id]===m?'m'+m:'')).join('')}</div></div>`:''}</article>`
}
function answer(id,value){
 if(view.done)return
 const q=db[id],a=view.answers[id]||''
 view.answers[id]=q.type==='多选题'?(a.includes(value)?a.replace(value,''):[...a,value].sort().join('')):q.type==='简答题'?value:a===value?'':value
 save()
 if(q.type!=='简答题')$('#q'+id).outerHTML=question(id,view.ids.indexOf(id))
 card()
}
function mark(id,m){
 state.marks[id]=m;save()
 const el=$('#q'+id)
 if(!visible(id))showList()
 else el.outerHTML=question(id,view.ids.indexOf(id))
 card()
}
function jump(id){
 if(!visible(id)){filter=0;showList();card()}
 $('#q'+id).scrollIntoView()
}
function card(){
 const {ids,done}=view,empty=ids.filter(id=>!filled(id)),todo=ids.filter(pending)
 const panel=$('.sticky'),offset=$('.grid')?.scrollTop||0
 panel.innerHTML=`<div class="row"><h2>答题卡</h2><small>已答 ${ids.length-empty.length} / ${ids.length}</small></div>
 <div class="grid">${ids.map((id,i)=>btn(i+1,`jump('${id}')`,(state.marks[id]?'m'+state.marks[id]:filled(id)?'done':'')+(filled(id)?' answered':''))).join('')}</div>
 <small style="color:#167341">● 掌握　</small><small style="color:#936805">● 不熟　</small><small style="color:#ba3434">● 做错</small>
 ${done?`<div class="actions space">${['全部','未作答 '+empty.length,'待复习 '+todo.length].map((t,i)=>btn(t,'filter='+i+';showList();card();scrollTo(0,0)',filter===i?'active':'')).join('')}</div>
 ${btn('再练一次','repeatMenu()','primary full space')}<div class="row space">${btn('重新抽题','draw(view.ids.length)','link')}${btn('只练本组待复习','start(view.ids.filter(pending),\'待复习题\')','link',!todo.length)}</div>`:
 `<div class="row space">${btn('未作答 '+empty.length+' 题'+(empty.length?' ↗':''),`jump('${empty[0]}')`,'link',!empty.length)}${btn('整组交卷','submitMenu()','primary')}</div>`}`
 $('.grid').scrollTop=offset
}
function submitMenu(){
 const left=view.ids.filter(id=>!filled(id))
 popup('确认整组交卷？',`<p>${left.length?'还有 '+left.length+' 题未作答。':'已全部作答。'}交卷后可查看全部解析，作答将锁定。</p>${btn('确认交卷','finish()','primary full')}${left.length?btn('跳到未答题',`modalBox.close();jump('${left[0]}')`,'full'):''}`)
}
function finish(){
 if(view.done)return
 view.done=true;view.time=Date.now()
 state.history.unshift(view);save();openRound(view)
}
function repeatMenu(){
 popup('再练一次','<p>保留这组题和复习标记，清空新一轮作答并隐藏解析。</p>'+btn('按原顺序重练','start([...view.ids].sort(),view.title)','primary full')+btn('打乱顺序重练','start(shuffled(view.ids),view.title)','full'))
}
const chapter=Number(new URLSearchParams(location.search).get('chapter'))
if(chapter>=1&&chapter<=9&&Number.isInteger(chapter))readNotes(chapter)
else home()
