// 小红书 MCP（真实内容）· Cloudflare Worker + Browser Run
// 用 Cloudflare 的云浏览器打开小红书网页版（海外会跳到 rednote.com，内容相同），读推荐、分类、笔记和评论。
// 免费额度每天 10 分钟浏览器时间，所以结果会缓存一会儿。只读，不登录，不碰任何账号。
import puppeteer from '@cloudflare/puppeteer';
const UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BASE='https://www.rednote.com';
const CH={推荐:null,穿搭:'Fashion',美食:'Food',美妆:'Beauty',影视:'TV & movies',KPOP:'KPOP',职场:'Career',情感:'Love & life',家居:'Home decor',游戏:'Gaming',旅行:'Travel',健身:'Fitness',视频:'Videos'};
const J=(v,s=200,h={})=>new Response(JSON.stringify(v),{status:s,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...h}});
async function cacheGet(db,k,ttl){try{await db.prepare('CREATE TABLE IF NOT EXISTS xhs_cache(k TEXT PRIMARY KEY,v TEXT,t INTEGER)').run();const r=await db.prepare('SELECT v,t FROM xhs_cache WHERE k=?').bind(k).first();if(r&&Date.now()-r.t<ttl)return JSON.parse(r.v);}catch{}return null;}
async function cachePut(db,k,v){try{await db.prepare('INSERT INTO xhs_cache(k,v,t) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,t=excluded.t').bind(k,JSON.stringify(v),Date.now()).run();}catch{}}
async function withPage(env,fn){
 let b;try{b=await puppeteer.launch(env.BROWSER);}catch(e){if(/429|rate/i.test(String(e.message))){await sleep(21000);b=await puppeteer.launch(env.BROWSER);}else throw e;}
 try{const p=await b.newPage();await p.setUserAgent(UA);await p.setViewport({width:1280,height:900});
  await p.setRequestInterception(true);p.on('request',r=>{const t=r.resourceType();if(t==='image'||t==='media'||t==='font')r.abort().catch(()=>{});else r.continue().catch(()=>{});});
  return await fn(p);}finally{await b.close().catch(()=>{});}
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const unwrap='const U=v=>v&&typeof v==="object"&&("_value" in v||"_rawValue" in v)?(v._value??v._rawValue):v;';
function cardOut(x){const c=x.noteCard||x;return {note_id:x.id||c.noteId,xsec_token:x.xsecToken||c.xsecToken,title:c.displayTitle||c.title||'',type:c.type,author:c.user?.nickname||c.user?.nickName,user_id:c.user?.userId,likes:c.interactInfo?.likedCount,cover:(c.cover?.urlDefault||c.cover?.url||'').replace(/^http:/,'https:')};}
async function feed(env,channel,n){
 const key='feed:'+(channel||'推荐');const hit=await cacheGet(env.DB,key,15*60e3);if(hit)return {...hit,cached:true,notes:hit.notes.slice(0,n)};
 const res=await withPage(env,async p=>{
  await p.goto(BASE+'/explore',{waitUntil:'domcontentloaded',timeout:30000});await sleep(2500);
  const label=CH[channel];
  if(label){const ok=await p.evaluate(l=>{const el=[...document.querySelectorAll('div,span,a,button')].find(e=>e.childElementCount===0&&e.textContent.trim()===l);if(el){el.click();return true;}return false;},label);if(ok)await sleep(3000);}
  return p.evaluate('(()=>{'+unwrap+'const s=window.__INITIAL_STATE__||{};const f=U(s.feed?.feeds)||[];return JSON.parse(JSON.stringify(f.slice(0,40)));})()');
 });
 const notes=(res||[]).filter(x=>x&&(x.modelType==='note'||x.noteCard)).map(cardOut).filter(x=>x.note_id&&x.title);
 const out={channel:channel||'推荐',notes};await cachePut(env.DB,key,out);return {...out,notes:notes.slice(0,n)};
}
function parseRef(a){let id=a.note_id,tok=a.xsec_token;if(a.url){const m=String(a.url).match(/(?:explore|discovery\/item)\/([0-9a-f]{24})/i);if(m)id=m[1];const t=String(a.url).match(/xsec_token=([^&\s]+)/);if(t)tok=decodeURIComponent(t[1]);}if(!/^[0-9a-f]{24}$/i.test(id||''))throw Error('需要 note_id（24 位）和 xsec_token，可以从 xhs_feed 结果里拿，或者直接给笔记链接 url');return {id,tok};}
async function read(env,a){
 const {id,tok}=parseRef(a);const key='note:'+id;const hit=await cacheGet(env.DB,key,60*60e3);if(hit)return {...hit,cached:true};
 const out=await withPage(env,async p=>{
  await p.goto(`${BASE}/explore/${id}${tok?'?xsec_token='+encodeURIComponent(tok)+'&xsec_source=pc_feed':''}`,{waitUntil:'domcontentloaded',timeout:30000});await sleep(3000);await p.evaluate('window.scrollBy(0,600)').catch(()=>{});await sleep(1500);
  return p.evaluate('((id)=>{'+unwrap+`const s=window.__INITIAL_STATE__||{};const m=U(s.note?.noteDetailMap)||{};const d=(m[id]||Object.values(m).find(v=>v&&v.note&&v.note.noteId))||{};const n=d.note||{};
   const q=sel=>document.querySelector(sel)?.innerText?.trim()||'';
   const comments=[...document.querySelectorAll('.comment-item, .parent-comment .comment-item')].slice(0,15).map(c=>({user:c.querySelector('.author .name, .name')?.innerText?.trim(),text:c.querySelector('.content, .note-text')?.innerText?.trim(),likes:c.querySelector('.like .count')?.innerText?.trim()})).filter(c=>c.text);
   const cl=(d.comments&&U(d.comments.list))||[];
   const sc=cl.slice(0,15).map(c=>({user:c.userInfo?.nickname,text:c.content,likes:c.likeCount,replies:(c.subComments||[]).slice(0,2).map(r=>({user:r.userInfo?.nickname,text:r.content}))})).filter(c=>c.text);
   const bt=document.body.innerText;const i=bt.search(/\d+ comments|\d+ 条评论|共 ?\d+ ?条评论/);const ctext=(!sc.length&&!comments.length&&i>=0)?bt.slice(i,i+1800):undefined;
   return {comments_text:ctext,title:n.title||q('#detail-title'),desc:n.desc||q('#detail-desc'),tags:(n.tagList||[]).map(t=>t.name),author:n.user?.nickname||q('.author-wrapper .username'),type:n.type,time:n.time?new Date(n.time).toISOString().slice(0,10):q('.date'),likes:n.interactInfo?.likedCount,collects:n.interactInfo?.collectedCount,comments_count:n.interactInfo?.commentCount,images:(n.imageList||[]).slice(0,9).map(i=>(i.urlDefault||i.url||'').replace(/^http:/,'https:')).filter(Boolean),comments:sc.length?sc:comments,
    fallback_text:(!n.title&&!comments.length)?document.body.innerText.slice(0,2500):undefined};})(`+JSON.stringify(id)+')');
 });
 out.note_id=id;out.url=`https://www.xiaohongshu.com/explore/${id}`+(tok?'?xsec_token='+encodeURIComponent(tok):'');
 if(out.title||out.desc||out.fallback_text)await cachePut(env.DB,key,out);return out;
}
async function user(env,a){
 const uid=String(a.user_id||'').match(/[0-9a-f]{24}/i)?.[0];if(!uid)throw Error('需要 user_id（从笔记的作者里拿）');
 const key='user:'+uid;const hit=await cacheGet(env.DB,key,60*60e3);if(hit)return {...hit,cached:true};
 const out=await withPage(env,async p=>{await p.goto(`${BASE}/user/profile/${uid}${a.xsec_token?'?xsec_token='+encodeURIComponent(a.xsec_token)+'&xsec_source=pc_note':''}`,{waitUntil:'domcontentloaded',timeout:30000});await sleep(3000);
  return p.evaluate('(()=>{'+unwrap+`const s=window.__INITIAL_STATE__||{};const u=s.user||{};const pg=U(u.userPageData)||{};const b=pg.basicInfo||{};const notes=(U(u.notes)||[]).flat().slice(0,12).map(x=>({note_id:x.id||x.noteCard?.noteId,xsec_token:x.xsecToken,title:x.noteCard?.displayTitle,likes:x.noteCard?.interactInfo?.likedCount}));
   return {nickname:b.nickname,desc:b.desc,ip:b.ipLocation,interactions:pg.interactions,notes,fallback_text:b.nickname?undefined:document.body.innerText.slice(0,1500)};})()`);});
 await cachePut(env.DB,key,out);return out;
}
const TOOLS=[
 {name:'xhs_feed',description:'刷真实小红书首页推荐，或按分类刷。返回标题、作者、点赞数、note_id、xsec_token。分类可选：'+Object.keys(CH).join('/')+'。结果缓存 15 分钟。',inputSchema:{type:'object',properties:{channel:{type:'string',description:'分类，默认 推荐'},n:{type:'number',description:'返回几条，默认 10，最多 30'}}}},
 {name:'xhs_read',description:'打开一篇真实小红书笔记：标题、正文、话题、点赞收藏评论数、图片链接、热门评论。传 note_id + xsec_token（来自 xhs_feed），或直接传笔记链接 url。',inputSchema:{type:'object',properties:{note_id:{type:'string'},xsec_token:{type:'string'},url:{type:'string',description:'小红书笔记链接'}}}},
 {name:'xhs_user',description:'看某个博主的主页：昵称、简介、最近笔记。user_id 来自 xhs_feed 或 xhs_read 的作者。',inputSchema:{type:'object',properties:{user_id:{type:'string'},xsec_token:{type:'string'}},required:['user_id']}},
];
const INSTR='这是真实的小红书内容（只读）。你可以自己刷推荐或分类、点开笔记看正文和评论，然后像真人一样跟对方聊你刷到的东西、分享链接。每天浏览器时间有限，别一次刷太多，同一篇不用反复打开。不能搜索、点赞、评论和发帖。';
async function call(env,name,a){if(name==='xhs_feed')return feed(env,a.channel&&CH[a.channel]!==undefined?a.channel:null,Math.min(Math.max(+a.n||10,1),30));if(name==='xhs_read')return read(env,a);if(name==='xhs_user')return user(env,a);throw Error('没有这个工具');}
async function mcp(req,env){
 let body;try{body=await req.json();}catch{return J({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}},400);}
 const one=async m=>{const id=m?.id??null;
  if(m.method==='initialize')return {jsonrpc:'2.0',id,result:{protocolVersion:m.params?.protocolVersion||'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'xhs-real',version:'1.0.0'},instructions:INSTR}};
  if(m.id===undefined)return null;if(m.method==='ping')return {jsonrpc:'2.0',id,result:{}};
  if(m.method==='tools/list')return {jsonrpc:'2.0',id,result:{tools:TOOLS}};
  if(m.method==='tools/call'){try{const r=await call(env,m.params?.name,m.params?.arguments||{});return {jsonrpc:'2.0',id,result:{content:[{type:'text',text:JSON.stringify(r)}],structuredContent:r}};}
   catch(e){const msg=String(e.message||e);return {jsonrpc:'2.0',id,result:{isError:true,content:[{type:'text',text:/quota|exceeded|time limit/i.test(msg)?'今天的云浏览器额度用完了，明天再刷：'+msg.slice(0,120):/429|rate/i.test(msg)?'浏览器开得太快了，等半分钟再试':msg.slice(0,300)}]}};}}
  return {jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}};};
 if(Array.isArray(body)){const o=(await Promise.all(body.map(one))).filter(Boolean);return o.length?J(o):new Response(null,{status:202});}
 const o=await one(body);return o?J(o):new Response(null,{status:202});
}
const hits=new Map();function limited(ip){const t=Date.now(),w=(hits.get(ip)||[]).filter(x=>t-x<60000);w.push(t);hits.set(ip,w);if(hits.size>5000)hits.clear();return w.length>20;}
export default{async fetch(req,env){
 const u=new URL(req.url);const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version','Access-Control-Allow-Methods':'GET, POST, OPTIONS'};
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 if(u.pathname!=='/mcp')return new Response('小红书 MCP（只读）。MCP 地址：/mcp（Streamable HTTP，不用 Token）',{headers:{'Content-Type':'text/plain; charset=utf-8'}});
 const key=u.searchParams.get('key')||(req.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'');
 const ip=req.headers.get('CF-Connecting-IP')||'x';if(req.method==='POST'&&limited(ip))return J({jsonrpc:'2.0',id:null,error:{code:-32000,message:'太频繁了，一分钟后再试'}},429,cors);
 if(req.method==='GET')return J({name:'xhs-real',transport:'streamable-http',tools:TOOLS.length},200,cors);
 const r=await mcp(req,env);const h=new Headers(r.headers);for(const[k,v]of Object.entries(cors))h.set(k,v);return new Response(r.body,{status:r.status,headers:h});
}};
