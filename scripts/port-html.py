"""Rebuild public/ported from the original single-file apps, so every change made to them is
written down here and checked (each edit asserts the text it expects to find, and says which one broke).

Claude Drive (the newest build, HTML-Drive.html, the copy made to run outside Claude's own window):

    python3 scripts/port-html.py --drive /path/to/HTML-Drive.html [out.html]

  writes public/ported/drive.html (or out.html). A newer build is ported the same way: run the same
  command, and the first assertion that no longer finds its text says exactly what moved. The two other
  builds of the same app also go through it (ClaudeDriveV5.html, ClaudeDriveV5.selftest.html: the page
  with the built-in self-tests plus a mock of Claude's runtime), so the self-tests run in the real frame:

    python3 scripts/port-html.py --drive /path/to/ClaudeDriveV5.selftest.html /tmp/drive-selftest.html

All four apps (the other three still come from their own folder):

    python3 scripts/port-html.py <folder with the finished apps> /path/to/HTML-Drive.html
"""
import re,sys,json
EM=re.compile('[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u2194-\u2199\u21A9\u21AA\u231A\u231B\u2328\u23CF\u23E9-\u23F3\u23F8-\u23FA\u25AA\u25AB\u25B6\u25C0\u25FB-\u25FE\u2934\u2935\u203C\u2049\u2122\u2139\u24C2\u3030\u303D\u3297\u3299]')
def sub(s,prs):
    for a,b,*n in prs:
        want=n[0] if n else 1; c=s.count(a); assert c==want,(a[:90],c,want); s=s.replace(a,b)
    return s
def svg(d): return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+d+'"/></svg>'
X='\u00d7'; SPARK='M12 3l2 6.500L20.500 12 14 14.500 12 21l-2-6.500L3.500 12 10 9.500z'
EM_OLD=re.compile('[\U0001F300-\U0001FAFF\U0001F000-\U0001F0FF☀-➿️⬆⬇]')
PORT_CSS = r"""
/* Web-AIOS port. On a touch screen or a phone: every control at least 40 px, and the row checkbox drawn at that size. */
@media (pointer:coarse),(max-width:620px){
 button,select,summary,[role=button]{min-width:40px;min-height:40px}
 .ib{flex:none}
 label:has(>input[type=checkbox]),label:has(>input[type=radio]){display:inline-flex;align-items:center;gap:6px;min-height:40px}
 .chip,.menu div,#q,input[type=text],input[type=search],input[type=number],input[type=email],input[type=password],input:not([type]){min-height:40px}
 td:has(>input.rowchk){width:40px;padding:0;text-align:center}
 input.rowchk{-webkit-appearance:none;appearance:none;position:relative;width:40px;height:40px;margin:0;border:0;background:none;cursor:pointer;vertical-align:middle}
 input.rowchk::before{content:"";position:absolute;inset:10px;border:2px solid var(--muted,#888);border-radius:5px}
 input.rowchk:checked::before{background:var(--accent,#1a73e8);border-color:var(--accent,#1a73e8)}
 input.rowchk:checked::after{content:"";position:absolute;left:16px;top:11px;width:6px;height:12px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
}
"""

def port_drive(s):
    """HTML-Drive.html (or one of its sister builds) in, the page the desktop frames out."""
    # The big blobs are set aside so no rule below can touch them: the engine (gzip + base64) and the
    # app's copy of its own page shell (PAGE), which is kept in step with every change to the shell.
    m=re.search(r'^<script type="application/octet-stream" id="src-engine">[^\n]*</script>$',s,re.M); assert m,"engine block"
    ENG=m.group(0); s=s.replace(ENG,"@@ENGINE@@",1)
    m=re.search(r'^const PAGE=(\{.*\});$',s,re.M); assert m,"PAGE line"
    PAGE_LINE=m.group(0); P=json.loads(m.group(1)); s=s.replace(PAGE_LINE,"@@PAGE@@",1)
    assert json.dumps(P,ensure_ascii=False,separators=(',',':')).replace('<','\\u003c')==m.group(1),"PAGE cannot be rewritten the way it was written"
    page=[P["page"]]
    standalone="standalone:true" in s; assert ("standalone:true" in s)!=("standalone:false" in s),"which build is this?"
    def R(a,b,n=1,shell=False):
        """one edit, asserted: the text must be there exactly n times (and in the page shell once more when it is shell)"""
        nonlocal s
        if s.count(a)==0 and not standalone and re.search(r"\bAI\b",a):  # the sister builds of the app say Claude where this one says AI
            a=re.sub(r"\bAI\b","Claude",a); b=re.sub(r"\bAI\b","Claude",b)
        c=s.count(a); assert c==n,("expected "+str(n)+", found "+str(c),a[:100])
        s=s.replace(a,b)
        k=page[0].count(a); assert k==(n if shell else 0),("page copy",k,a[:80])
        page[0]=page[0].replace(a,b)
    def RE(rx,b,n=1):
        nonlocal s
        c=len(re.findall(rx,s)); assert c==n,("expected "+str(n)+", found "+str(c),rx[:90]); s=re.sub(rx,lambda m:b,s)

    # ---- 1. Files live in the desktop's database; the frame has none of its own. ----
    # Same names as the version before (store f, kv, idx), so every file already saved is read as it is.
    R("async init(){db=await open();if(!db){mode='memory'}return mode},","async init(){if(window.aiosHost){mode='host';return mode}db=await open();if(!db){mode='memory'}return mode},")
    R("async all(s){if(mode==='memory')return","async all(s){if(mode==='host'){const r=await aiosHost.db.all(s);return s==='f'?r.map(unpack):r}if(mode==='memory')return")
    R("async get(s,k){if(mode==='memory')return","async get(s,k){if(mode==='host'){const r=await aiosHost.db.get(s,k);return s==='f'?unpack(r):r}if(mode==='memory')return")
    R("async put(s,v,k){if(mode==='memory'){","async put(s,v,k){if(mode==='host'){if(s==='f')v=await pack(v);return aiosHost.db.put(s,keyOf(s,v,k),v)}if(mode==='memory'){")
    R("async del(s,k){if(mode==='memory'){","async del(s,k){if(mode==='host')return aiosHost.db.del(s,k);if(mode==='memory'){")
    R("async clear(s){if(mode==='memory'){","async clear(s){if(mode==='host')return aiosHost.db.clear(s);if(mode==='memory'){")
    R("async keys(s,pre){if(mode==='memory')","async keys(s,pre){if(mode==='host')throw new Error('Listing keys is not offered by the desktop');if(mode==='memory')")
    # a file saved while the host was starting must not be lost when someone looks at where files live
    R("${ENV.storage==='memory'?","${ENV.storage==='host'?'Kept in the Web-AIOS desktop (its own database, on this device)':ENV.storage==='memory'?")

    # ---- 2. The model chosen in Web-AIOS Settings: a provider with no key in here. ----
    R("const Conns={\n of(prov){const c=Cfg.d.ai;if(prov==='openai')","const AIOS_CONN={id:'aios',name:'Model set in Web-AIOS',base:'',key:'',model:'auto:default',models:[]};\nconst Conns={\n of(prov){const c=Cfg.d.ai;if(prov==='aios')return AIOS_CONN;if(prov==='openai')")
    R("return APP.standalone?all.filter(p=>p.id!=='sample'):all},","return(window.aiosHost&&aiosHost.ai?[{id:'aios',label:'Web-AIOS (the model set in Settings)',ok:!Cfg.d.ai.localOnly,why:Cfg.d.ai.localOnly?'Local only is on (AI Harness → Limits)':''}]:[]).concat(APP.standalone?all.filter(p=>p.id!=='sample'):all)},")
    R("IMPL.openai=async o=>{","""IMPL.aios=async o=>{
 let r;try{r=await aiosHost.ask({messages:o.wire,maxTokens:o.maxTokens,effort:o.effort,tools:(o.tools||[]).map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema||{type:'object',properties:{}}}}))},{signal:o.signal,onPart:p=>{if(p.text!=null)o.onText&&o.onText(p.text);if(p.reasoning!=null)o.onReasoning&&o.onReasoning(p.reasoning)}})}
 catch(e){if(e.name==='AbortError')throw e;throw new AiError('host',e.message)}
 const toolCalls=r.toolCalls.map(t=>{let input={},bad=false;try{input=t.args?JSON.parse(t.args):{}}catch(e){bad=true}return{id:t.id,name:t.name,input,bad}});
 return{text:r.text,reasoning:r.reasoning,toolCalls,stop:r.finish,usage:{in:0,out:0,reasoning:0},truncated:r.finish==='length',modelApplied:null,
  assistantWire:{role:'assistant',content:r.text||'',reasoning:r.reasoning,...(r.toolCalls.length?{tool_calls:r.toolCalls.map(t=>({id:t.id,type:'function',signature:t.signature,function:{name:t.name,arguments:t.args||'{}'}}))}:{})}};
};
IMPL.openai=async o=>{""")
    # the chat's model menu and the Harness list know the one model the desktop offers
    R("if(prov==='ollama'){if(!Ollama.models.length){","if(prov==='aios'){const o=document.createElement('option');o.value='auto:default';o.textContent='Model set in Web-AIOS';ms.appendChild(o);ms.value='auto:default'}\n  else if(prov==='ollama'){if(!Ollama.models.length){")
    R("   if(p.id==='sample'||p.id==='anthropic')allClaudeModels()","   if(p.id==='aios')add('auto:default','Model set in Web-AIOS');\n   else if(p.id==='sample'||p.id==='anthropic')allClaudeModels()")
    R("label(ref){const r=splitRef(ref);if(!r)return'';","label(ref){const r=splitRef(ref);if(!r)return'';if(r.provider==='aios')return'Model set in Web-AIOS';")
    # no talk of Claude's own window, or of keys, where the desktop already holds the model
    R("Open the artifact inside Claude, or add an API key in Settings → AI.","Choose a model in Web-AIOS Settings, or add a key of your own in Settings → AI.")

    # ---- 3. What a sandboxed frame cannot do, said plainly instead of failing. ----
    # Web-AIOS has the model setting; the frame's own address for Ollama would only ever be refused, and the
    # page must not knock on this computer's servers every minute.
    R("async probe(){if(IN_ARTIFACT()){this.up=false;return false}","async probe(){if(IN_ARTIFACT()||window.aiosHost){this.up=false;this.err='Local models are chosen in Web-AIOS Settings';return false}")
    R("Prov.list=function(){const l=_provList(),art=IN_ARTIFACT();const p={id:'ollama',label:'Ollama · this Mac',ok:!art&&Ollama.up&&Ollama.models.length>0,why:art?'Local models are reachable from the downloaded app, not from inside the Claude window':!Ollama.up?","Prov.list=function(){const l=_provList(),art=IN_ARTIFACT();const p={id:'ollama',label:'Ollama · this Mac',ok:!art&&Ollama.up&&Ollama.models.length>0,why:window.aiosHost?'Local models are chosen in Web-AIOS Settings, not in this window':art?'Local models are reachable from the downloaded app, not from inside the Claude window':!Ollama.up?")
    # no file pickers of the browser's own: the page falls back to its upload and download paths
    R("const APP={name:'"+("HTML-Drive" if standalone else "ClaudeDrive")+"',label:'"+("HTML-Drive" if standalone else "Drive")+"',standalone:"+("true" if standalone else "false")+"};","const APP={name:'Claude Drive',label:'Drive',standalone:"+("true" if standalone else "false")+"};\n/* a frame with no origin of its own may not open the browser's folder or file pickers: they throw. Without them the page uses its own upload and download paths. */\n['showDirectoryPicker','showOpenFilePicker','showSaveFilePicker'].forEach(k=>{try{Object.defineProperty(window,k,{value:undefined,configurable:true})}catch(e){}});")
    # changes to the app itself cannot be written back into the desktop: say so, offer the download
    R("async way(){if(IN_ARTIFACT())","async way(){if(window.aiosHost)return'none';if(IN_ARTIFACT())")
    RE(r"saveBlob\('(?:HTML-Drive|ClaudeDrive)-backup-'","saveBlob('Claude-Drive-backup-'",1)
    # the name, in the page and in its copy
    R("<title>"+("HTML-Drive" if standalone else "ClaudeDrive")+"</title>","<title>Claude Drive</title>",1,True)
    R('<div class="logo"><i></i><span>'+("HTML-Drive" if standalone else "Drive")+'</span></div>','<div class="logo"><i></i><span>Drive</span></div>',1,True)
    R("var f=await kv(await db(),'selfhandle').catch(function(){}),n='HTML-Drive.html';","var f=await kv(await db(),'selfhandle').catch(function(){}),n='Claude-Drive.html';")
    return finish(s,page,P,ENG,PAGE_LINE,RE)


def finish(s,page,P,ENG,PAGE_LINE,RE0):
    """pictures instead of symbols, phone layout, then put the set-aside blobs back"""
    standalone="standalone:true" in s
    AIW="AI" if standalone else "Claude"
    VS="\ufe0f"
    def R(a,b,n=1,shell=False):
        nonlocal s
        if s.count(a)==0 and not standalone and re.search(r"\bAI\b",a):  # the sister builds of the app say Claude where this one says AI
            a=re.sub(r"\bAI\b","Claude",a); b=re.sub(r"\bAI\b","Claude",b)
        c=s.count(a); assert c==n,("expected "+str(n)+", found "+str(c),a[:100])
        s=s.replace(a,b)
        k=page[0].count(a); assert k==(n if shell else 0),("page copy",k,a[:80])
        page[0]=page[0].replace(a,b)
    # ---- 4. No emoji in the interface. Pictures are the app's own drawn icons; the rest is plain words. ----
    # 4a. the page shell (and its copy)
    R("Enter; ✦ to ask "+AIW+")","Enter)",1,True)
    R("<b>✦ AI assistant</b>","<b>AI assistant</b>",1,True)
    R('title="Activity &amp; traces">⏱</button>','title="Activity &amp; traces" aria-label="Activity and traces"><svg class="li" viewBox="0 0 24 24" aria-hidden="true"><use href="#l-timer"/></svg></button>',1,True)
    R('title="Wider">↔</button>','title="Wider" aria-label="Wider">'+svg("M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4")+'</button>',1,True)
    R('id="aiclear" title="New chat">＋</button>','id="aiclear" title="New chat" aria-label="New chat">＋</button>',1,True)
    R('<button class="btn sm" id="aiclose">✕</button>','<button class="btn sm" id="aiclose" title="Close" aria-label="Close">×</button>',1,True)
    # 4b. menus, the palette and the Studio tiles are written "symbol label"; the symbol becomes the drawn icon of the same name
    emo=re.search(r"const EMO=\{([^}]*)\};",s); assert emo,"EMO"
    pairs=re.findall(r"'([^']+)':'(\w+)'",emo.group(1)); assert len(pairs)>=30,len(pairs)
    g2i={g.replace(VS,""):i for g,i in pairs if EM.search(g)}
    keep=[(g,i) for g,i in pairs if not EM.search(g)]
    toks=[(":"+i+":",i) for i in dict.fromkeys(i for g,i in pairs if EM.search(g))]
    new="const EMO={"+",".join("'%s':'%s'"%(k,v) for k,v in keep+toks)+"};"
    s=s.replace(emo.group(0),new,1)
    alt="|".join(re.escape(g) for g in sorted(g2i,key=len,reverse=True))
    def tok(m): return m.group(1)+":"+g2i[m.group(2)]+":"+m.group(3)
    t1=re.compile(r"(\[')("+alt+")"+VS+"?( )"); n1=len(t1.findall(s)); assert n1==27,("menu labels",n1); s=t1.sub(tok,s)
    t2=re.compile(r"(\['[\w]+',')("+alt+")"+VS+"?(','[^']+',')"); n2=len(t2.findall(s)); assert n2==15,("studio tiles",n2); s=t2.sub(lambda m:m.group(1)+":"+g2i[m.group(2)]+":"+m.group(3),s)
    s=s.replace("menus and the palette are written as \"📄 Word document\": swap the leading symbol for the drawn one","menus and the palette are written as \":doc: Word document\": swap the leading :name: for the drawn icon")
    # 4c. the assistant's tool lines: the name says it all
    def RE(rx,b,n):
        nonlocal s
        c=len(re.findall(rx,s)); assert c==n,("expected "+str(n)+", found "+str(c),rx[:90]); s=re.sub(rx,lambda m:b,s)
    RE(r"const TOOL_ICON=\{[^}]*\};","const TOOL_ICON={};",1)
    R("${TOOL_ICON[ev.name]||'⚙'} ","")
    R("TOOL_ICON.web_search='🌐';\n","")
    R("TOOL_ICON.data_tables='▦';TOOL_ICON.data_query='▦';\n","")
    R("' — failed':' ✓')","' — failed':' — done')")
    R("{run:'▶',llm:'✦',tool:'⚙'}[n.kind]||'•'","{run:'run',llm:'AI',tool:'tool'}[n.kind]||'-'")
    # 4d. words where a symbol stood for a word
    R("Press ✧ (top right) to chat with ","Press the star button (top right) to chat with ")
    R('data-id="${id}">✕</b>','data-id="${id}" aria-label="Remove">×</b>')
    R("(p.ok?'':'✕ ')+p.label","(p.ok?'':'Not ready: ')+p.label")
    R("(v?'✓ Approved':'✕ Denied')","(v?'Approved':'Denied')")
    R("<summary>⚠ ${weak.length}","<summary>${weak.length}")
    R("\">⚠ ${an2.flags.length}","\">${an2.flags.length}")
    R("'Copied ✓'","'Copied'",3)
    R("'Saved ✓'","'Saved'")
    R("'🔊 Read aloud'","'Read aloud'",3)
    R("b.textContent=v?'■':'🎙';","b.textContent=v?'Stop':'Mic';")
    R("b.id='aimic';b.textContent='🎙';","b.id='aimic';b.textContent='Mic';")
    R("b.textContent='🕘';b.title='Saved chats'","b.textContent='Chats';b.title='Saved chats'")
    R('title="Remove">✕</b>','title="Remove" aria-label="Remove">×</b>',2)
    R('data-act="clearsearch">✕ Clear search</span>','data-act="clearsearch">Clear search</span>')
    R('data-act="askterm">✦ Ask AI this</span>','data-act="askterm">Ask AI this</span>')
    R("or press ✦ to ask ","or use the AI button to ask ")
    R('data-act="bulkask">✦ Ask AI</span>','data-act="bulkask">Ask AI</span>')
    R('data-act="bulkstar">★ Star</span>','data-act="bulkstar">Star</span>')
    R('data-act="bulkai">✦ More…</span>','data-act="bulkai">More…</span>')
    R('data-act="bulkclear">✕</span>','data-act="bulkclear" aria-label="Clear selection">×</span>')
    R("${f.starred?' ★':''}","${f.starred?' '+li('star'):''}",2)
    R('style="color:var(--danger)">⚠</span>','style="color:var(--danger)" aria-label="Problem">!</span>')
    R('Has an AI summary" style="color:var(--aiaccent)">✦</span>','Has an AI summary" style="color:var(--aiaccent)">\'+li(\'spark\')+\'</span>')
    R('<div data-v="">📁 My Drive</div>','<div data-v="">My Drive</div>')
    R('px">📁 ${esc(t.f.name)}</div>','px">${esc(t.f.name)}</div>')
    R("title:'✦ Create with AI'","title:'Create with AI'")
    R("<h3>✦ Summary</h3>","<h3>Summary</h3>")
    R("{title:'✦ Proposed change'","{title:'Proposed change'")
    R("📅","\\ud83d\\udcc5",3)
    R('data-tks="ai">✦ Find tasks in my files</span>','data-tks="ai">Find tasks in my files</span>')
    R("${x==='pptx'?' ✦':''}","${x==='pptx'?' (AI)':''}")
    R('<div style="font-size:54px">🔒</div>','<div><svg class="li" viewBox="0 0 24 24" aria-hidden="true" style="width:54px;height:54px"><use href="#l-key"/></svg></div>')
    R("[['select','☝','Move'],['pen','✏"+VS+"','Draw'],['note','🗒','Note'],['text','Aa','Text'],['rect','▭','Box'],['oval','◯','Oval'],['line','↗','Arrow'],['erase','⌫','Erase']]","[['select','','Move'],['pen','','Draw'],['note','','Note'],['text','Aa','Text'],['rect','','Box'],['oval','','Oval'],['line','','Arrow'],['erase','','Erase']]")
    R('data-b="ai">✦ Draw a diagram</button>','data-b="ai">Draw a diagram</button>')
    R("run(c.checked?'☑ ':'☐ ',s)","run(c.checked?'[x] ':'[ ] ',s)")
    R("'•◦▪'[i%3]","'\\u2022\\u25e6\\u25aa'[i%3]")
    R('id="vsum">✦ Summarize</button>','id="vsum">Summarize</button>')
    R('id="vask">✦ Ask</button>','id="vask">Ask</button>')
    R('id="vdesc">✦ Describe this image</button>','id="vdesc">Describe this image</button>')
    R("visually with ✦.","visually with the AI button.")
    R("{label:'✦ Edit sheet with AI'}","{label:'Edit sheet with AI'}",2)
    R("{label='✦ Edit with AI'}","{label='Edit with AI'}")
    R('fxok" style="display:none">✓</button>','fxok" style="display:none" aria-label="Accept">OK</button>')
    R("'✓ saved'","'Saved'",2)
    R("['🖍','Highlight'","['Mark','Highlight'")
    R("['☐','Checklist'","['Task','Checklist'")
    R("['☐',()=>line('- [ ] ')]","['[ ]',()=>line('- [ ] ')]")
    R("f.passes?'✓':f.attempts>=this.MAX_TRIES?'✗':'○'","f.passes?'Pass':f.attempts>=this.MAX_TRIES?'Fail':'○'")
    R("locked:['🔒','#5f6368']","locked:['LOCK','#5f6368']")
    R("(⚙ → Storage)","(Settings → Storage)")
    R("methods marked ⛔ need the downloaded copy","methods marked \"downloaded copy only\" need the downloaded copy")
    R("'⛔ downloaded copy only'","'downloaded copy only'",3)
    R("<b>⛔ Needs the downloaded copy.</b>","<b>Needs the downloaded copy.</b>")
    R("o?'✓':d.getDate()","o?'OK':d.getDate()")
    R('id="mnew">✎ Compose</button>','id="mnew">Compose</button>')
    R("[['inbox','📥 Inbox'],['unread','● Unread'],['starred','★ Starred'],['sent','📤 Sent'],['drafts','📝 Drafts'],['all','🗂 All mail']]","[['inbox','Inbox'],['unread','● Unread'],['starred','Starred'],['sent','Sent'],['drafts','Drafts'],['all','All mail']]")
    R('id="msum">✦ Summarize</button>','id="msum">Summarize</button>')
    R('id="mrep">✦ Draft reply</button>','id="mrep">Draft reply</button>')
    R('id="mask">✦ Ask AI…</button>','id="mask">Ask AI…</button>')
    # the plain-text and markdown editors have a text box with no name
    R('<textarea id="ta" spellcheck="false" wrap=','<textarea id="ta" aria-label="File contents" spellcheck="false" wrap=')
    R('<textarea id="ta" spellcheck="true">','<textarea id="ta" aria-label="File contents" spellcheck="true">')
    R('<input type="checkbox" class="rowchk" ${sel.has(f.id)?\'checked\':\'\'}>','<input type="checkbox" class="rowchk" aria-label="Select ${esc(f.name)}" ${sel.has(f.id)?\'checked\':\'\'}>')
    R("<div>📎 ${esc(x.name)}","<div>${li('doc')} ${esc(x.name)}")
    R('placeholder="✦ Tell AI what to write or change','placeholder="Tell AI what to write or change')
    R("'✓ '+await Mail.ad(a).test(a)","'OK: '+await Mail.ad(a).test(a)")
    R("'✗ '+er.message","'Failed: '+er.message")
    R("'✓ Connected · '","'Connected · '")
    R("r.ok?'✓':'✗'","r.ok?'Yes':'No'")
    R("startsWith('<tr><td>✓')","startsWith('<tr><td>Yes')")
    R("A ✗ usually means","A \"No\" usually means")
    R("r.ok===true?'✓':r.ok===false?'✗':'–'","r.ok===true?'Yes':r.ok===false?'No':'–'")
    R("(phone ↔ Mac)","(phone and Mac)")
    R('<div class="banner">⚠ This view','<div class="banner">This view')
    # 4e. whatever "symbol word" is left in a button or label loses its symbol; a lone cross becomes the times sign
    fam=re.compile(r"(?<=[\'\">(`])(?:✦|✎|✍|✂|✏"+VS+"?|⇋|▶|🗑|⚑|✕|✓|✗|⚠) (?=[A-Za-z$])")
    left=fam.findall(s); print("family sweep:",len(left),sorted(set(left))) if left else None
    s=fam.sub("",s); s=s.replace("✕","×")
    for g in sorted(set(EM.findall(s))): print("LEFT",repr(g),hex(ord(g)),[s[m.start()-40:m.end()+30].replace("\n"," ") for m in re.finditer(re.escape(g),s)][:3])
    assert not EM.search(s),"a picture symbol is still in the page"
    assert not EM.search(page[0]),"a picture symbol is still in the page shell"
    # ---- 5. A phone, and names for what has none: a style block of the port's own, outside the app's source ----
    a="*/\n</style></head><body>\n<script"; assert s.count(a)==1,"end of the styles"
    s=s.replace(a,"*/\n</style><style id=\"aios-port\">"+PORT_CSS+"</style></head><body>\n<script",1)
    # ---- the blobs go back where they were ----
    P["page"]=page[0]
    s=s.replace("@@PAGE@@","const PAGE="+json.dumps(P,ensure_ascii=False,separators=(',',':')).replace('<','\\u003c')+";",1).replace("@@ENGINE@@",ENG,1)
    assert "@@" not in s.replace(ENG,""),"a set-aside block was not put back"
    return s

def main():
    a=sys.argv[1:]; O="public/ported/"
    if a and a[0]=="--drive":
        assert len(a) in (2,3),"usage: port-html.py --drive <HTML-Drive.html> [out.html]"
        open(a[2] if len(a)==3 else O+"drive.html","w",encoding="utf8").write(port_drive(open(a[1],encoding="utf8").read())); return
    assert len(a)==2,"usage: port-html.py <folder with the finished apps> <HTML-Drive.html>   or   port-html.py --drive <HTML-Drive.html> [out.html]"
    A=a[0].rstrip("/")+"/"; open(O+"drive.html","w",encoding="utf8").write(port_drive(open(a[1],encoding="utf8").read()))
    s=open(A+"city-shooter-enhanced.html",encoding='utf8').read(); s=sub(s,[("els.container.appendChild(renderer.domElement);","renderer.domElement.setAttribute('aria-label','City'); els.container.appendChild(renderer.domElement);")]); assert not EM_OLD.search(s); open(O+"city.html","w").write(s)

    s=open(A+"ThreeJSExperiences.html",encoding='utf8').read()
    a=s.index("    const res=await fetch('https://openrouter.ai"); b=s.index("    const parsed=extractJSON(text);")
    s=s[:a]+"    const r=await aiosHost.ask({ messages:[{role:'system', content:sys},{role:'user', content:prompt}] });\n    const text=r.text;\n"+s[b:]
    s=sub(s,[("  const key=(document.getElementById('or-key').value||'').trim();\n  const model=(document.getElementById('or-model').value||'openai/gpt-4o-mini').trim();\n",""),
    ("  if (!key){ status.textContent='Save an API key first.'; return; }\n",""),("  localStorage.setItem('nexus.openrouter.key', key);\n",""),('<canvas id="view">','<canvas id="view" aria-label="Worlds">'),("status.textContent='Network error';","status.textContent=err.message;"),
    ('<h3>OpenRouter</h3>','<h3>Generate</h3>')])
    s,n=re.subn(r'  <label class="f">API Key.*?\n  <label class="f">Model<.*?\n','',s); assert n==1
    i=s.index("  bindAtelierKey = document.getElementById('or-key');"); j=s.index("toast('Key saved locally');\n  });\n",i)+len("toast('Key saved locally');\n  });\n"); s=s[:i]+s[j:]
    open(O+"nexus.html","w").write(s)

    s=open(A+"FrameForge_VideoEditor_V2_1.html",encoding='utf8').read(); s=s.replace('\u2b07 ','').replace('\u2715',X).replace('\u2713','OK').replace('\u2726',svg(SPARK)); assert not EM_OLD.search(s)
    open(O+"frameforge.html","w").write(s)

main()
