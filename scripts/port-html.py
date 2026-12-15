"""Rebuild public/ported from the original single-file apps, so every change made to them is
written down here and checked (each edit asserts the text it expects to find).

    python3 scripts/port-html.py <folder with the finished apps> <folder with ClaudeDrivePt2.html>
"""
import re,sys
A=sys.argv[1].rstrip("/")+"/"; H=sys.argv[2].rstrip("/")+"/"; O="public/ported/"
EM=re.compile('[\U0001F300-\U0001FAFF\U0001F000-\U0001F0FF☀-➿️⬆⬇]')
def sub(s,prs):
    for a,b,*n in prs:
        want=n[0] if n else 1; c=s.count(a); assert c==want,(a[:90],c,want); s=s.replace(a,b)
    return s
def svg(d): return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+d+'"/></svg>'
X='×'; SPARK='M12 3l2 6.500L20.500 12 14 14.500 12 21l-2-6.500L3.500 12 10 9.500z'
s=open(H+"ClaudeDrivePt2.html",encoding='utf8').read()
# 1. Files live in the desktop's database; the frame has none of its own.
s=sub(s,[
("async init(){db=await open();if(!db){mode='memory'}return mode},","async init(){if(window.aiosHost){mode='host';return mode}db=await open();if(!db){mode='memory'}return mode},"),
("async all(s){return","async all(s){if(mode==='host')return aiosHost.db.all(s);return"),
("async get(s,k){return mode","async get(s,k){if(mode==='host')return aiosHost.db.get(s,k);return mode"),
("async put(s,v,k){if","async put(s,v,k){if(mode==='host')return aiosHost.db.put(s,keyOf(s,v,k),v);if"),
("async del(s,k){if","async del(s,k){if(mode==='host')return aiosHost.db.del(s,k);if"),
("async clear(s){if","async clear(s){if(mode==='host')return aiosHost.db.clear(s);if"),
# 2. The model the person chose in Settings, with no key in here.
(" list(){const c=Cfg.d.ai,art=IN_ARTIFACT();return["," list(){const c=Cfg.d.ai,art=IN_ARTIFACT();return[\n  ...(window.aiosHost&&aiosHost.ai?[{id:'aios',label:'Web-AIOS (the model set in Settings)',ok:true,why:''}]:[]),"),
("ids unique',()=>{const ms=allClaudeModels();","ids unique',()=>{const ms=allClaudeModels(true);"),
("function allClaudeModels(){","function allClaudeModels(full){if(!full&&Prov.current()==='aios')return[{id:'auto:default',label:'Model set in Web-AIOS',tier:'default',grp:'Web-AIOS',auto:true}];"),
("IMPL.openai=async o=>{","""IMPL.aios=async o=>{
 let r;try{r=await aiosHost.ask({messages:o.wire,maxTokens:o.maxTokens,effort:o.effort,tools:(o.tools||[]).map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema||{type:'object',properties:{}}}}))},{signal:o.signal,onPart:p=>{if(p.text!=null)o.onText&&o.onText(p.text);if(p.reasoning!=null)o.onReasoning&&o.onReasoning(p.reasoning)}})}
 catch(e){if(e.name==='AbortError')throw e;throw new AiError('host',e.message)}
 const toolCalls=r.toolCalls.map(t=>{let input={},bad=false;try{input=JSON.parse(t.args||'{}')}catch(e){bad=true}return{id:t.id,name:t.name,input,bad}});
 return{text:r.text,reasoning:r.reasoning,toolCalls,stop:r.finish,usage:{in:0,out:0,reasoning:0},truncated:r.finish==='length',modelApplied:null,
  assistantWire:{role:'assistant',content:r.text||'',reasoning:r.reasoning,...(r.toolCalls.length?{tool_calls:r.toolCalls.map(t=>({id:t.id,type:'function',signature:t.signature,function:{name:t.name,arguments:t.args||'{}'}}))}:{})}};
};
IMPL.openai=async o=>{"""),
("You are Claude, built into ClaudeDrive","You are the assistant built into Claude Drive"),
("Outside Claude, add an Anthropic API key or any OpenAI-compatible endpoint.","It uses the model chosen in Web-AIOS Settings. You can also add a key of your own here."),
("Open ⚙ Settings → AI and add an Anthropic API key or any OpenAI-compatible endpoint.","Choose a model in Web-AIOS Settings, or add a key of your own here."),
# 3. Pictures of buttons, redrawn without emoji.
('>✉<span class="d','>'+svg("M3 6h18v12H3zM3 7l9 7 9-7")+'<span class="d'),
('storage)">⚙</button>','storage)">'+svg("M4 7h9M17 7h3M4 17h3M11 17h9M15 4.500v5M9 14.500v5")+'</button>'),
('>✦</button>\n <bu','>'+svg(SPARK)+'</button>\n <bu'),('>✧</button>\n</he','>'+svg(SPARK)+'</button>\n</he'),
('traces">⏱</button>','traces">'+svg("M3 12h4l3-8 4 16 3-8h4")+'</button>'),
("Press ✧ (top right)","Press the star (top right)"),
])
for d,e,p in [("home","\U0001F3E0","M4 11l8-7 8 7v9h-5v-6H9v6H4z"),("drive","\U0001F4C1","M3 6h6l2 2h10v11H3z"),("shared","\U0001F465","M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-4 3-6 6-6s6 2 6 6M16 5a3 3 0 0 1 0 6M18 14c2 .700 3 2.500 3 6"),("recent","\U0001F552","M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2"),("starred","☆","M12 4l2.400 5 5.600.700-4 3.900 1 5.400-5-2.700L7 19l1-5.400L4 9.700 9.600 9z"),("spam","⛔","M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM6.500 6.500l11 11"),("trash","\U0001F5D1","M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13")]:
    m=re.search(r'data-v="'+d+r'">'+e+'️? ',s); assert m,d
    s=s[:m.start()]+'data-v="'+d+'">'+svg(p)+' '+s[m.end():]
for a,b in [("✕",X),("✗","No"),("⚠","!"),("✅",""),("✰","")]: s=s.replace(a,b)
s=s.replace("✓</td","Yes</td").replace("'✓':'No'","'Yes':'No'").replace("'✓':r.ok===false","'Yes':r.ok===false").replace("<tr><td>✓","<tr><td>Yes").replace("Copied ✓","Copied").replace("Saved ✓","Saved").replace("'✓ '+await","'OK: '+await")
s=re.sub('✓ ?','',s); s=re.sub('[★] ?','Starred ',s).replace("?' Starred '","?' (starred)'").replace("'Starred Starred'","'Starred'").replace("Starred Star<","Star<")
s=re.sub('(?<=[\'"`>])'+EM.pattern+'+️? (?=\\S)','',s); s=EM.sub('',s)
for a,b in [("Enter;  to ask Claude)","Enter)"),("or press  to ask Claude","or use the button above to ask the assistant"),("Claude wants to","The assistant wants to"),("Claude can still","The assistant can still"),("Ask Claude","Ask AI"),("Tell Claude","Tell AI"),("Edit with Claude","Edit with AI"),("Edit sheet with Claude","Edit sheet with AI"),("Create with Claude","Create with AI"),("Claude is not connected","No model is connected"),("<b>Claude isn't connected in this view.</b>","<b>No model is connected.</b>"),("I'm Claude, inside your Drive","I'm the assistant inside your Drive"),("Let Claude search","Let the assistant search"),("chat with Claude about","chat about"),("let Claude create","let the assistant create"),("Right now Claude is reached through","Right now the assistant runs on"),("Claude writes it into","The assistant writes it into"),("<title>ClaudeDrive","<title>Claude Drive"),("Welcome to ClaudeDrive","Welcome to Claude Drive")]:
    assert a in s,a; s=s.replace(a,b)
# Below 820px the original squeezes its labels into a 64px rail; on a phone make it icons only.
s=sub(s,[('class="rowchk" ','class="rowchk" aria-label="Select ${esc(f.name)}" ')]); s=sub(s,[("@media (max-width:820px){.mlist{width:100%}.mread{display:none}}","@media (max-width:820px){.mlist{width:100%}.mread{display:none}}\n@media (max-width:620px){nav{width:52px;padding:8px 4px}.nv{font-size:0;gap:0;justify-content:center;padding:7px 0}#newbtn{font-size:0;padding:12px 15px}#newbtn::before{content:'+';font-size:20px;line-height:1}#content{margin:0 6px 6px 0;padding:12px}header{gap:4px;padding:8px}.logo{font-size:0;gap:0}#q{min-width:0;padding:11px 14px}.ib{flex:none;width:36px}#content th:nth-child(n+3),#content td:nth-child(n+3):not(:last-child){display:none}}")])
assert not EM.search(s); open(O+"drive.html","w").write(s)

s=open(A+"city-shooter-enhanced.html",encoding='utf8').read(); s=sub(s,[("els.container.appendChild(renderer.domElement);","renderer.domElement.setAttribute('aria-label','City'); els.container.appendChild(renderer.domElement);")]); assert not EM.search(s); open(O+"city.html","w").write(s)

s=open(A+"ThreeJSExperiences.html",encoding='utf8').read()
a=s.index("    const res=await fetch('https://openrouter.ai"); b=s.index("    const parsed=extractJSON(text);")
s=s[:a]+"    const r=await aiosHost.ask({ messages:[{role:'system', content:sys},{role:'user', content:prompt}] });\n    const text=r.text;\n"+s[b:]
s=sub(s,[("  const key=(document.getElementById('or-key').value||'').trim();\n  const model=(document.getElementById('or-model').value||'openai/gpt-4o-mini').trim();\n",""),
("  if (!key){ status.textContent='Save an API key first.'; return; }\n",""),("  localStorage.setItem('nexus.openrouter.key', key);\n",""),('<canvas id="view">','<canvas id="view" aria-label="Worlds">'),("status.textContent='Network error';","status.textContent=err.message;"),
('<h3>OpenRouter</h3>','<h3>Generate</h3>')])
s,n=re.subn(r'  <label class="f">API Key.*?\n  <label class="f">Model<.*?\n','',s); assert n==1
i=s.index("  bindAtelierKey = document.getElementById('or-key');"); j=s.index("toast('Key saved locally');\n  });\n",i)+len("toast('Key saved locally');\n  });\n"); s=s[:i]+s[j:]
open(O+"nexus.html","w").write(s)

s=open(A+"FrameForge_VideoEditor_V2_1.html",encoding='utf8').read(); s=s.replace('\u2b07 ','').replace('\u2715',X).replace('\u2713','OK').replace('\u2726',svg(SPARK)); assert not EM.search(s)
open(O+"frameforge.html","w").write(s)
