// Swiftalk — FullStack Ultimate v2
// 2 files: package.json + server.js
// Backend: Express + WS + SQLite + Upload + WebRTC signaling
// Frontend: Pure JavaScript UI (modern look), with search, edit/delete, calls

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const WebSocket = require('ws');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });
const PORT = process.env.PORT || 3000;
const UPLOADS = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS)) fs.mkdirSync(UPLOADS, { recursive: true });

// ===================== DB =====================
const db = new sqlite3.Database(path.join(__dirname, 'swiftalk.db'));
db.serialize(()=>{
  db.run(`CREATE TABLE IF NOT EXISTS users(
    id TEXT PRIMARY KEY,
    pseudo TEXT UNIQUE,
    pass TEXT,
    avatar TEXT,
    status TEXT,
    createdAt INTEGER
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS threads(
    id TEXT PRIMARY KEY,
    type TEXT,
    name TEXT,
    members TEXT,
    createdAt INTEGER
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS messages(
    id TEXT PRIMARY KEY,
    threadId TEXT,
    authorId TEXT,
    authorPseudo TEXT,
    text TEXT,
    attachment TEXT,
    createdAt INTEGER,
    edited INTEGER DEFAULT 0,
    deleted INTEGER DEFAULT 0,
    reactions TEXT
  )`);
  // seed
  db.get("SELECT id FROM threads WHERE id='general'", (e,row)=>{
    if(!row) db.run("INSERT INTO threads VALUES (?,?,?,?,?)", ['general','room','Général','[]',Date.now()]);
  });
});

function hash(s){ let h=0; for(let i=0;i<s.length;i++) h=(h*31 + s.charCodeAt(i))>>>0; return h.toString(16); }

app.use(cors());
app.use(express.json({ limit: '30mb' }));
app.use('/uploads', express.static(UPLOADS));

// ===================== Upload =====================
const upload = multer({ storage: multer.diskStorage({
  destination: (req,file,cb)=> cb(null, UPLOADS),
  filename: (req,file,cb)=> cb(null, Date.now()+'_'+(file.originalname||'file').replace(/[^a-zA-Z0-9_.-]/g,'_'))
})});
app.post('/api/upload', upload.single('file'), (req,res)=>{
  if(!req.file) return res.status(400).json({error:'no file'});
  res.json({ ok:true, url:'/uploads/'+req.file.filename, mime:req.file.mimetype, name:req.file.originalname });
});

// ===================== Auth & Profile =====================
app.post('/api/register', (req,res)=>{
  const {pseudo,password} = req.body||{};
  if(!pseudo||!password) return res.status(400).json({error:'need pseudo+password'});
  const id = uuidv4();
  db.run("INSERT INTO users VALUES (?,?,?,?,?,?)", [id,pseudo,hash(password),null,'online',Date.now()], (err)=>{
    if(err) return res.status(409).json({error:'exists'});
    res.json({ok:true, user:{id,pseudo,avatar:null,status:'online'}});
  });
});
app.post('/api/login', (req,res)=>{
  const {pseudo,password} = req.body||{};
  db.get("SELECT * FROM users WHERE pseudo=?", [pseudo], (err,row)=>{
    if(!row || row.pass !== hash(password)) return res.status(401).json({error:'invalid'});
    res.json({ok:true, user:{id:row.id,pseudo:row.pseudo,avatar:row.avatar,status:row.status}});
  });
});
app.post('/api/profile', (req,res)=>{
  const {userId, avatar, status} = req.body||{};
  db.run("UPDATE users SET avatar=?, status=? WHERE id=?", [avatar||null, status||'online', userId], (err)=>{
    if(err) return res.status(500).json({error:'db'});
    res.json({ok:true});
  });
});
app.get('/api/users/search', (req,res)=>{
  const q = String(req.query.q||'').toLowerCase();
  db.all("SELECT id,pseudo FROM users WHERE lower(pseudo) LIKE ? ORDER BY pseudo LIMIT 20", ['%'+q+'%'], (e,rows)=> res.json({users:rows||[]}) );
});

// ===================== Threads & DMs =====================
app.get('/api/threads', (req,res)=>{
  db.all("SELECT id,type,name,members,createdAt FROM threads ORDER BY createdAt DESC", [], (e,rows)=> res.json({threads: rows||[]}) );
});
app.post('/api/threads', (req,res)=>{
  const {name, type, members} = req.body||{};
  if(!name) return res.status(400).json({error:'need name'});
  const id = uuidv4();
  db.run("INSERT INTO threads VALUES (?,?,?,?,?)", [id, type||'room', name, JSON.stringify(members||[]), Date.now()], (err)=>{
    if(err) return res.status(500).json({error:'db'});
    res.json({ok:true, thread:{id,name,type: type||'room', members: members||[]} });
  });
});
app.post('/api/threads/dm', (req,res)=>{
  const {meId, otherPseudo} = req.body||{};
  if(!meId || !otherPseudo) return res.status(400).json({error:'need meId+otherPseudo'});
  db.get("SELECT id,pseudo FROM users WHERE pseudo=?", [otherPseudo], (e,u)=>{
    if(!u) return res.status(404).json({error:'user not found'});
    const id = uuidv4();
    db.run("INSERT INTO threads VALUES (?,?,?,?,?)", [id,'dm', u.pseudo, JSON.stringify([meId, u.id]), Date.now()], (err)=>{
      if(err) return res.status(500).json({error:'db'});
      res.json({ok:true, thread:{id,name:u.pseudo,type:'dm',members:[meId,u.id]}});
    });
  });
});

// ===================== Search & Message ops =====================
app.get('/api/search', (req,res)=>{
  const q = String(req.query.q||'').toLowerCase();
  db.all("SELECT * FROM messages WHERE lower(text) LIKE ? ORDER BY createdAt DESC LIMIT 200", ['%'+q+'%'], (e,rows)=> res.json({results: rows||[]}) );
});
app.post('/api/msg/edit', (req,res)=>{
  const {msgId, text, userId} = req.body||{};
  db.get("SELECT * FROM messages WHERE id=?", [msgId], (e,row)=>{
    if(!row) return res.status(404).json({error:'not found'});
    if(row.authorId !== userId) return res.status(403).json({error:'not owner'});
    db.run("UPDATE messages SET text=?, edited=1 WHERE id=?", [text, msgId], (err)=> res.json({ok:true}) );
  });
});
app.post('/api/msg/delete', (req,res)=>{
  const {msgId, userId} = req.body||{};
  db.get("SELECT * FROM messages WHERE id=?", [msgId], (e,row)=>{
    if(!row) return res.status(404).json({error:'not found'});
    if(row.authorId !== userId) return res.status(403).json({error:'not owner'});
    db.run("UPDATE messages SET deleted=1 WHERE id=?", [msgId], (err)=> res.json({ok:true}) );
  });
});

// ===================== WebSocket realtime & signaling =====================
const clients = new Map(); // ws -> {userId,pseudo,threadId}
function send(ws,o){ try{ ws.send(JSON.stringify(o)) }catch(e){} }
function broadcastThread(threadId, payload){
  for(const [sock, st] of clients.entries()){
    if(st.threadId === threadId && sock.readyState === WebSocket.OPEN){
      send(sock, payload);
    }
  }
}

wss.on('connection', ws => {
  clients.set(ws, {userId:null,pseudo:null,threadId:'general'});

  ws.on('message', raw => {
    let msg; try{ msg=JSON.parse(raw) }catch{ return }
    const st = clients.get(ws);

    if(msg.type==='AUTH'){
      st.userId = msg.userId||null;
      st.pseudo = msg.pseudo||'•';
      clients.set(ws, st);
      db.all("SELECT id,type,name,members FROM threads ORDER BY createdAt DESC", [], (e,rows)=> send(ws,{type:'THREADS',threads:rows||[]}) );
      return;
    }
    if(msg.type==='GET_THREADS'){
      db.all("SELECT id,type,name,members FROM threads ORDER BY createdAt DESC", [], (e,rows)=> send(ws,{type:'THREADS',threads:rows||[]}) );
      return;
    }
    if(msg.type==='JOIN'){
      st.threadId = msg.threadId || 'general';
      clients.set(ws, st);
      db.all("SELECT * FROM messages WHERE threadId=? AND deleted=0 ORDER BY createdAt ASC", [st.threadId], (e,rows)=> send(ws,{type:'HISTORY',threadId:st.threadId,history:rows||[]}) );
      return;
    }
    if(msg.type==='MESSAGE'){
      const threadId = msg.threadId || st.threadId || 'general';
      const m = {
        id: uuidv4(),
        threadId,
        authorId: st.userId,
        authorPseudo: st.pseudo || '•',
        text: String(msg.text||'').slice(0,2000),
        attachment: msg.attachment ? JSON.stringify(msg.attachment) : null,
        createdAt: Date.now(),
        edited: 0,
        deleted: 0,
        reactions: JSON.stringify({})
      };
      if(!m.text && !m.attachment) return;
      db.run("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?,?)",
        [m.id,m.threadId,m.authorId,m.authorPseudo,m.text,m.attachment,m.createdAt,m.edited,m.deleted,m.reactions],
        (err)=>{
          if(err) return;
          broadcastThread(m.threadId, {type:'MESSAGE',message:m});
        });
      return;
    }
    if(msg.type==='REACTION'){
      db.get("SELECT * FROM messages WHERE id=?", [msg.msgId], (e,row)=>{
        if(!row) return;
        let reactions={}; try{ reactions=JSON.parse(row.reactions||'{}') }catch{ reactions={} }
        reactions[msg.reaction] = (reactions[msg.reaction]||0)+1;
        db.run("UPDATE messages SET reactions=? WHERE id=?", [JSON.stringify(reactions), msg.msgId], (err)=>{
          broadcastThread(row.threadId, {type:'REACTION', msgId: msg.msgId, reactions});
        });
      });
      return;
    }
    if(msg.type==='SIGNAL'){
      // forward signaling to target userId
      for(const [sock, st2] of clients.entries()){
        if(st2.userId === msg.to && sock.readyState === WebSocket.OPEN){
          send(sock, {type:'SIGNAL', from: st.userId, data: msg.data});
        }
      }
      return;
    }
  });

  ws.on('close', ()=> clients.delete(ws));
});

// ===================== App Shell & UI (modern look) =====================
app.get('/', (req,res)=>{
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Swiftalk</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>`);
});
app.get('/app.js', (req,res)=>{
  res.type('application/javascript').send(`(function(){
// utils
function el(tag, props, ...kids){ const n=document.createElement(tag); if(props){ for(const k in props){ if(k==='class') n.className=props[k]; else if(k==='text') n.textContent=props[k]; else if(k==='html') n.innerHTML=props[k]; else if(k==='style') Object.assign(n.style, props[k]); else n.setAttribute(k, props[k]); } } for(const c of kids){ if(c) n.appendChild(c);} return n; }
function fmt(ts){ const d=new Date(ts); return d.toLocaleTimeString(); }

// styles (modern)
const css = el('style',{html:\`
:root{--bg:#0c1228;--panel:#0f1633;--panel2:#0b1130;--ink:#eaf0ff;--muted:#94a6d8;--border:rgba(255,255,255,.08);--accent:#5a8bff;--me:#1a73e8;--you:#2a2f51;--red:#ff4d4f}
:root[data-theme=light]{--bg:#f7f9ff;--panel:#ffffff;--panel2:#eef2ff;--ink:#0b1030;--muted:#556389;--border:rgba(0,0,0,.08);--accent:#235dff;--me:#1a73e8;--you:#eef2ff}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;background:var(--bg);color:var(--ink);font:15px ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial}
#app{display:flex;height:100vh;overflow:hidden}
.sidebar{width:340px;max-width:88vw;background:linear-gradient(180deg,var(--panel),var(--panel2));border-right:1px solid var(--border);display:flex;flex-direction:column}
.sb-head{padding:12px;border-bottom:1px solid var(--border);display:grid;grid-template-columns:1fr auto}
.search{padding:10px 12px}
.search input{width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:12px;background:transparent;color:inherit}
.tabs{display:flex;gap:8px;padding:10px 12px}
.tab{padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:rgba(255,255,255,.04);cursor:pointer}
.tab.active{outline:2px solid var(--accent)}
.list{list-style:none;margin:0;padding:6px 8px;overflow:auto;flex:1}
.item{position:relative;display:flex;gap:10px;align-items:center;padding:10px;border-radius:12px;cursor:pointer}
.item:hover{background:rgba(255,255,255,.04)}
.dot{margin-left:auto;width:9px;height:9px;border-radius:50%;background:var(--red);display:none}
.menu-actions{padding:10px 12px;border-top:1px solid var(--border);display:grid;gap:8px}
.btn{padding:10px;border:1px solid var(--border);border-radius:12px;background:rgba(255,255,255,.05);color:var(--ink);cursor:pointer;text-align:left}
.chat{flex:1;display:flex;flex-direction:column}
.topbar{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid var(--border);background:linear-gradient(180deg,var(--panel),var(--panel2))}
.actions{display:flex;gap:8px}
.messages{flex:1;overflow:auto;padding:18px;display:flex;flex-direction:column;gap:10px;background:linear-gradient(180deg,transparent,rgba(0,0,0,.05))}
.msg{max-width:72%;padding:10px 14px;border-radius:16px;word-wrap:break-word;position:relative}
.msg.me{align-self:flex-end;background:var(--me);color:#fff}
.msg.you{align-self:flex-start;background:var(--you);color:#fff}
.meta{font-size:11px;opacity:.75;margin-top:6px}
.menu{position:absolute;right:0;top:0;background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:6px;display:none;z-index:5}
.menu button{display:block;width:100%;text-align:left;padding:6px 10px;border:none;background:transparent;color:inherit;cursor:pointer}
.composer{display:flex;gap:8px;align-items:center;padding:10px;border-top:1px solid var(--border);background:linear-gradient(180deg,var(--panel),var(--panel2))}
.input{flex:1;padding:10px 14px;border-radius:20px;border:1px solid var(--border);background:transparent;color:inherit}
.ghost{background:rgba(255,255,255,.06);border:1px solid var(--border);border-radius:12px;padding:10px 12px;color:var(--ink);cursor:pointer}
.primary{background:linear-gradient(180deg,#6aa2ff,#4b86ff);color:white;border:none;border-radius:12px;padding:10px 14px;font-weight:900;cursor:pointer}
.overlay{display:none;position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:6}
.overlay.show{display:block}
.phone .sidebar{position:fixed;height:100vh;transform:translateX(-101%);z-index:7;transition:.2s}
.phone .sidebar.open{transform:translateX(0)}
.callbar button{margin-left:6px}\`});
document.head.appendChild(css);

// layout
const root = document.getElementById('root');
const appc = el('div',{id:'app'}); root.appendChild(appc);

// sidebar
const sidebar = el('aside',{class:'sidebar'});
const sbHead  = el('div',{class:'sb-head'}); sbHead.appendChild(el('div',{html:'<strong>Swiftalk</strong>'})); sidebar.appendChild(sbHead);

const searchWrap = el('div',{class:'search'});
const searchInput = el('input',{placeholder:'Rechercher des messages…',id:'searchInput'});
searchWrap.appendChild(searchInput); sidebar.appendChild(searchWrap);

const tabs = el('div',{class:'tabs'});
const tabRooms = el('button',{class:'tab',text:'Salons'});
const tabDMs   = el('button',{class:'tab',text:'DMs'});
tabs.append(tabRooms, tabDMs); sidebar.appendChild(tabs);

const listRooms = el('ul',{class:'list'});
const listDMs   = el('ul',{class:'list', style:{display:'none'}});
sidebar.append(listRooms, listDMs);

const actionsBox = el('div',{class:'menu-actions'});
const btnNewRoom = el('button',{class:'btn',text:'Nouveau salon'});
const btnNewDM   = el('button',{class:'btn',text:'Nouveau DM'});
const btnTheme   = el('button',{class:'btn',text:'Clair/Sombre'});
const btnLogout  = el('button',{class:'btn',text:'Déconnexion'});
actionsBox.append(btnNewRoom, btnNewDM, btnTheme, btnLogout);
sidebar.appendChild(actionsBox);

// chat
const chat = el('main',{class:'chat'});
const top  = el('div',{class:'topbar'});
const title = el('div',{id:'chatTitle',text:'—'});
const actions = el('div',{class:'actions'});
const callBtn = el('button',{class:'ghost',text:'📞'});
const videoBtn= el('button',{class:'ghost',text:'🎥'});
const settingsBtn = el('button',{class:'ghost',text:'⚙'});
actions.append(callBtn, videoBtn, settingsBtn);
top.append(title, actions);

const messages = el('section',{class:'messages',id:'messages'});

const composer = el('footer',{class:'composer'});
const attachInput = el('input',{type:'file',accept:'image/*,video/*,audio/*,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document',style:{display:'none'}});
const camInput = el('input',{type:'file',accept:'image/*,video/*',style:{display:'none'}}); camInput.setAttribute('capture','environment');
const attachBtn = el('button',{class:'ghost',text:'📎'});
const camBtn    = el('button',{class:'ghost',text:'📷'});
const micBtn    = el('button',{class:'ghost',text:'🎤'});
const input     = el('input',{class:'input',id:'msgInput',placeholder:'Message…'});
const sendBtn   = el('button',{class:'primary',text:'Envoyer'});
composer.append(attachInput, camInput, attachBtn, camBtn, micBtn, input, sendBtn);

chat.append(top, messages, composer);

// overlay + settings
const overlay = el('div',{class:'overlay'});
const modal = el('div',{style:{display:'none',position:'fixed',inset:'0',zIndex:'8',alignItems:'center',justifyContent:'center'}});
const card = el('div',{style:{width:'min(520px,92vw)',background:'linear-gradient(180deg,var(--panel),var(--panel2))',border:'1px solid var(--border)',borderRadius:'16px',padding:'16px',color:'var(--ink)'}});
const head = el('div',{style:{display:'flex',justifyContent:'space-between',alignItems:'center',fontWeight:'900',marginBottom:'10px'}, text:'Réglages'});
const close = el('button',{class:'ghost',text:'Fermer'}); head.appendChild(close);
const phoneLabel = el('label',{text:' Mode spécial téléphone'}); const phoneChk = el('input',{type:'checkbox'}); phoneLabel.prepend(phoneChk);
const themeLabel = el('label',{text:' Thème clair'}); const themeChk = el('input',{type:'checkbox'}); themeLabel.prepend(themeChk);
const notifLabel = el('label',{text:' Notifications navigateur'}); const notifChk = el('input',{type:'checkbox'}); notifLabel.prepend(notifChk);
card.append(head, phoneLabel, themeLabel, notifLabel);
modal.appendChild(card);

// assemble
document.body.append(overlay, modal);
appc.append(sidebar, chat);

// state
let user=null, ws=null, current='general', threads={}, unread={};
let recording=false, mediaRecorder=null, chunks=[];

// theming
if(localStorage.getItem('swiftalk.theme')==='light'){ document.documentElement.setAttribute('data-theme','light'); }

// helpers
function itemThread(t){
  const li = el('li',{class:'item',id:'thread-'+t.id});
  li.innerHTML = '<div style="width:36px;height:36px;border-radius:10px;background:rgba(255,255,255,.06);display:grid;place-items:center;font-weight:800">'+(t.name?t.name[0].toUpperCase():'#')+'</div><div><div style="font-weight:800">'+(t.name||'Sans nom')+'</div><div style="opacity:.7;font-size:12px">'+(t.type||'room')+'</div></div>';
  const dot = el('div',{class:'dot',id:'dot-'+t.id}); li.appendChild(dot);
  li.onclick = ()=> join(t.id);
  return li;
}
function renderThreads(list){
  listRooms.innerHTML=''; listDMs.innerHTML=''; threads={};
  for(const t of list){ threads[t.id]=t; const it=itemThread(t); if(t.type==='dm') listDMs.appendChild(it); else listRooms.appendChild(it); }
}
function ctxMenuFor(messageEl, m){
  const menu = el('div',{class:'menu'});
  const b1 = el('button',{text:'Éditer'});
  const b2 = el('button',{text:'Supprimer'});
  menu.append(b1,b2);
  messageEl.appendChild(menu);
  messageEl.oncontextmenu = (e)=>{ e.preventDefault(); menu.style.display='block'; menu.style.right='0'; menu.style.top='0'; };
  messageEl.onclick = ()=> menu.style.display='none';
  b1.onclick = async ()=>{
    const txt = prompt('Nouveau texte ?', m.text||''); if(!txt) return;
    const r = await fetch('/api/msg/edit',{method:'POST',headers:{'Content-Type':'application/json'},body: JSON.stringify({msgId:m.id,text:txt,userId:user.id})}).then(r=>r.json());
    if(r.ok){ ws && ws.send(JSON.stringify({type:'JOIN', threadId: current})); }
  };
  b2.onclick = async ()=>{
    const r = await fetch('/api/msg/delete',{method:'POST',headers:{'Content-Type':'application/json'},body: JSON.stringify({msgId:m.id,userId:user.id})}).then(r=>r.json());
    if(r.ok){ ws && ws.send(JSON.stringify({type:'JOIN', threadId: current})); }
  };
}
function renderMessage(m){
  if(m.deleted) return;
  const d = el('div',{class:'msg '+(user && m.authorId===user.id?'me':'you'), id:'msg-'+m.id});
  const who = el('div',{style:{fontWeight:'800'}, text: m.authorPseudo||'•'});
  d.appendChild(who);
  if(m.text) d.appendChild(el('div',{text:m.text}));
  if(m.attachment){
    try{
      const att = typeof m.attachment==='string' ? JSON.parse(m.attachment) : m.attachment;
      if(att && att.url){
        if(att.mime.startsWith('image/')) d.appendChild(el('img',{src:att.url,style:{maxWidth:'280px'}}));
        else if(att.mime.startsWith('video/')){ const v=el('video',{src:att.url}); v.controls=true; v.style.maxWidth='320px'; d.appendChild(v); }
        else if(att.mime.startsWith('audio/')){ const a=el('audio',{src:att.url}); a.controls=true; d.appendChild(a); }
        else { const a=el('a',{href:att.url,text:att.name||att.url}); a.target='_blank'; d.appendChild(a); }
      }
    }catch(e){}
  }
  d.appendChild(el('div',{class:'meta',text:fmt(m.createdAt)+(m.edited?' • modifié':'')}));
  // reactions
  const bar = el('div',{});
  ['❤️','👍','😂','😮'].forEach(r=>{
    const b=el('button',{class:'ghost',text:r}); b.style.marginRight='4px';
    b.onclick = (ev)=>{ ev.stopPropagation(); if(ws) ws.send(JSON.stringify({type:'REACTION', msgId:m.id, reaction:r})); };
    bar.appendChild(b);
  });
  d.appendChild(bar);
  // context menu
  if(user && m.authorId===user.id) ctxMenuFor(d, m);
  messages.appendChild(d);
  messages.scrollTop = messages.scrollHeight;
}
function join(id){
  current=id; title.textContent=(threads[id]&&threads[id].name)||id; messages.innerHTML='';
  ws && ws.send(JSON.stringify({type:'JOIN', threadId:id}));
  const dot=document.getElementById('dot-'+id); if(dot) dot.style.display='none';
}

// uploads
async function uploadFile(file){
  const fd=new FormData(); fd.append('file', file);
  const r = await fetch('/api/upload',{method:'POST', body: fd}).then(r=>r.json());
  if(r.ok) return {url:r.url,mime:r.mime,name:r.name};
  return null;
}

// events
tabRooms.onclick = ()=>{ listRooms.style.display='block'; listDMs.style.display='none'; tabRooms.classList.add('active'); tabDMs.classList.remove('active'); };
tabDMs.onclick   = ()=>{ listRooms.style.display='none'; listDMs.style.display='block'; tabDMs.classList.add('active'); tabRooms.classList.remove('active'); };
btnTheme.onclick = ()=>{ const cur=document.documentElement.getAttribute('data-theme'); if(cur==='light'){ document.documentElement.removeAttribute('data-theme'); localStorage.setItem('swiftalk.theme','dark'); } else { document.documentElement.setAttribute('data-theme','light'); localStorage.setItem('swiftalk.theme','light'); } };
btnLogout.onclick= ()=> location.reload();

btnNewRoom.onclick = async ()=>{
  const name = prompt('Nom du salon ?'); if(!name) return;
  const r = await fetch('/api/threads',{method:'POST',headers:{'Content-Type':'application/json'},body: JSON.stringify({name,type:'room'})}).then(r=>r.json());
  if(r.ok && ws) ws.send(JSON.stringify({type:'GET_THREADS'}));
};
btnNewDM.onclick = async ()=>{
  const who = prompt('Pseudo du destinataire ?'); if(!who||!user) return;
  const r = await fetch('/api/threads/dm',{method:'POST',headers:{'Content-Type':'application/json'},body: JSON.stringify({meId:user.id, otherPseudo: who})}).then(r=>r.json());
  if(r.ok && ws) ws.send(JSON.stringify({type:'GET_THREADS'})); else alert(r.error||'Erreur DM');
};

settingsBtn.onclick = ()=>{ modal.style.display='flex'; phoneChk.checked=document.body.classList.contains('phone'); themeChk.checked=(document.documentElement.getAttribute('data-theme')==='light'); notifChk.checked=(Notification && Notification.permission==='granted'); };
close.onclick = ()=> modal.style.display='none';
phoneChk.onchange = ()=>{ if(phoneChk.checked) document.body.classList.add('phone'); else document.body.classList.remove('phone'); };
themeChk.onchange = ()=> btnTheme.onclick();
notifChk.onchange = async ()=>{ if(notifChk.checked){ if(Notification.permission!=='granted'){ try{ await Notification.requestPermission(); }catch{} } } };

attachBtn.onclick = ()=> attachInput.click();
camBtn.onclick    = ()=> camInput.click();
attachInput.onchange = async function(){ if(this.files[0]){ const up=await uploadFile(this.files[0]); if(up && ws) ws.send(JSON.stringify({type:'MESSAGE',threadId:current,text:'',attachment:up})); this.value=''; } };
camInput.onchange = async function(){ if(this.files[0]){ const up=await uploadFile(this.files[0]); if(up && ws) ws.send(JSON.stringify({type:'MESSAGE',threadId:current,text:'',attachment:up})); this.value=''; } };

let recording=false, mediaRecorder=null, chunks=[];
micBtn.onclick = async ()=>{
  try{
    if(!recording){
      const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      mediaRecorder = new MediaRecorder(stream);
      chunks = [];
      mediaRecorder.ondataavailable = e => { if(e.data.size) chunks.push(e.data); };
      mediaRecorder.onstop = async () => {
        const blob = new Blob(chunks,{type:'audio/webm'});
        const file = new File([blob],'vocal.webm',{type:'audio/webm'});
        const up = await uploadFile(file);
        if(up && ws) ws.send(JSON.stringify({type:'MESSAGE',threadId:current,text:'',attachment:up}));
      };
      mediaRecorder.start(); recording=true; micBtn.textContent='■';
    } else { mediaRecorder.stop(); recording=false; micBtn.textContent='🎤'; }
  }catch(e){ alert('Micro non autorisé'); }
};

sendBtn.onclick = ()=>{ const text=input.value.trim(); if(!text || !ws) return; ws.send(JSON.stringify({type:'MESSAGE',threadId:current,text})); input.value=''; };

// search
searchInput.oninput = async function(){
  const q = this.value.trim();
  if(!q){ // reload lists
    ws && ws.send(JSON.stringify({type:'GET_THREADS'}));
    return;
  }
  const r = await fetch('/api/search?q='+encodeURIComponent(q)).then(r=>r.json());
  // show results in messages area (preview)
  messages.innerHTML = '';
  (r.results||[]).forEach(m=>{
    const p = el('div',{class:'msg you'});
    p.appendChild(el('div',{text:(m.authorPseudo||'•')}));
    if(m.text) p.appendChild(el('div',{text:m.text}));
    p.appendChild(el('div',{class:'meta',text:fmt(m.createdAt)+' • '+m.threadId}));
    p.onclick = ()=>{ join(m.threadId); };
    messages.appendChild(p);
  });
};

// calls (very minimal WebRTC UI demo between two tabs/users)
let pc=null, localStream=null;
async function initPeer(video){
  pc = new RTCPeerConnection();
  pc.onicecandidate = e => { if(e.candidate && ws) ws.send(JSON.stringify({type:'SIGNAL', to: prompt('UserId du correspondant ?'), data:{candidate:e.candidate}})); };
  pc.ontrack = ev => {
    let elv = document.getElementById('remote'); if(!elv){ elv = document.createElement('video'); elv.id='remote'; elv.autoplay=true; elv.playsInline=true; elv.style.maxWidth='240px'; document.body.appendChild(elv); }
    elv.srcObject = ev.streams[0];
  };
  localStream = await navigator.mediaDevices.getUserMedia({audio:true, video: !!video});
  localStream.getTracks().forEach(t=> pc.addTrack(t, localStream));
  let selfv = document.getElementById('self'); if(!selfv){ selfv=document.createElement('video'); selfv.id='self'; selfv.muted=true; selfv.autoplay=true; selfv.playsInline=true; selfv.style.maxWidth='180px'; document.body.appendChild(selfv); }
  selfv.srcObject = localStream;
}
callBtn.onclick = async ()=>{
  await initPeer(false);
  const to = prompt('UserId du correspondant ?'); if(!to) return;
  const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
  ws && ws.send(JSON.stringify({type:'SIGNAL', to, data:{offer}}));
};
videoBtn.onclick = async ()=>{
  await initPeer(true);
  const to = prompt('UserId du correspondant ?'); if(!to) return;
  const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
  ws && ws.send(JSON.stringify({type:'SIGNAL', to, data:{offer}}));
};

// auth + ws
async function start(){
  const login = confirm('OK = Connexion, Annuler = Création');
  const pseudo = prompt('Pseudo ?'); if(!pseudo) return start();
  const pass = prompt('Mot de passe ?'); if(!pass) return start();
  if(login){
    var r = await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body: JSON.stringify({pseudo,password:pass})}).then(r=>r.json());
    if(!r.ok){ alert(r.error||'Erreur'); return start(); } user = r.user;
  } else {
    var r2 = await fetch('/api/register',{method:'POST',headers:{'Content-Type':'application/json'},body: JSON.stringify({pseudo,password:pass})}).then(r=>r.json());
    if(!r2.ok){ alert(r2.error||'Erreur'); return start(); } user = r2.user;
  }
  ws = new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');
  ws.onopen = ()=>{ ws.send(JSON.stringify({type:'AUTH', userId:user.id, pseudo:user.pseudo})); join('general'); };
  ws.onmessage = async (e)=>{
    const msg = JSON.parse(e.data);
    if(msg.type==='THREADS'){ renderThreads(msg.threads||[]); }
    if(msg.type==='HISTORY'){ messages.innerHTML=''; (msg.history||[]).forEach(renderMessage); }
    if(msg.type==='MESSAGE'){ if(msg.message.threadId===current) renderMessage(msg.message); else { const d=document.getElementById('dot-'+msg.message.threadId); if(d) d.style.display='block'; } }
    if(msg.type==='REACTION'){ /* optional visual update */ }
    if(msg.type==='SIGNAL'){
      if(!pc){ await initPeer(true); }
      if(msg.data.offer){ await pc.setRemoteDescription(new RTCSessionDescription(msg.data.offer)); const ans=await pc.createAnswer(); await pc.setLocalDescription(ans); ws.send(JSON.stringify({type:'SIGNAL', to: msg.from, data:{answer:ans}})); }
      if(msg.data.answer){ await pc.setRemoteDescription(new RTCSessionDescription(msg.data.answer)); }
      if(msg.data.candidate){ try{ await pc.addIceCandidate(new RTCIceCandidate(msg.data.candidate)); }catch(e){} }
    }
  };
}
start();

})();`);
});

// fallback
app.use((req,res)=> res.redirect('/'));

// start
server.listen(PORT, ()=> console.log('Swiftalk — FullStack Ultimate v2 running at http://localhost:'+PORT) );
