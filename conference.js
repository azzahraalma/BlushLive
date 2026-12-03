(function(){
'use strict';

const $ = id => document.getElementById(id);
if(!$('conference')) return;

const USE_PUBLIC_ICE = false;
const ICE_CONFIG = USE_PUBLIC_ICE
  ? { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
  : { iceServers: [] };

const NO_SERVER_MSG = 'conference server not reachable — conference needs the blush live node server (run "node server.js" and open the https:// address). it does not work on static hosting like Vercel.';
const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile|Silk/i.test(navigator.userAgent || '')
  || !!(navigator.userAgentData && navigator.userAgentData.mobile)
  || (/Macintosh/i.test(navigator.userAgent || '') && navigator.maxTouchPoints > 1);
const MEDIA_ONLY = IS_MOBILE || !(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);

const FILTERS = [
  { id: 'none',    label: 'Normal',  css: '' },
  { id: 'blush',   label: 'Blush',   css: 'sepia(0.25) saturate(1.5) hue-rotate(310deg) brightness(1.08)' },
  { id: 'warm',    label: 'Warm',    css: 'sepia(0.35) saturate(1.3) hue-rotate(-10deg) brightness(1.05)' },
  { id: 'cool',    label: 'Cool',    css: 'saturate(1.1) hue-rotate(15deg) brightness(1.05) contrast(1.05)' },
  { id: 'vivid',   label: 'Vivid',   css: 'saturate(1.6) contrast(1.1)' },
  { id: 'soft',    label: 'Soft',    css: 'brightness(1.1) contrast(0.9) saturate(1.1)' },
  { id: 'dream',   label: 'Dreamy',  css: 'brightness(1.12) contrast(0.88) saturate(1.25) blur(0.6px)' },
  { id: 'vintage', label: 'Vintage', css: 'sepia(0.35) saturate(1.3) contrast(1.1) brightness(1.05)' },
  { id: 'sepia',   label: 'Sepia',   css: 'sepia(0.9)' },
  { id: 'noir',    label: 'Noir',    css: 'grayscale(1) contrast(1.35) brightness(0.95)' },
  { id: 'bw',      label: 'B&W',     css: 'grayscale(1)' }
];
const FILTER_OK = (typeof CanvasRenderingContext2D !== 'undefined') && ('filter' in CanvasRenderingContext2D.prototype);

const OVERLAYS = [
  { id: 'none',     label: 'None' },
  { id: 'vignette', label: 'Vignette' },
  { id: 'glow',     label: 'Soft glow' },
  { id: 'blush',    label: 'Blush frame' }
];

const QUALITY = {
  '360p': { w: 640,  h: 360, br: 600000 },
  '540p': { w: 960,  h: 540, br: 1200000 },
  '720p': { w: 1280, h: 720, br: 2000000 }
};

const EMOJIS = ['❤️', '👏', '😂', '🔥', '😮', '🎉', '👍', '🥰'];

const el = {};
[
  'cfLobby','cfPreviewBox','cfPreviewVideo','cfStatusOverlay','cfCamLine','cfMicLine','cfLevelBar',
  'cfOpenCamBtn','cfLobbyCamBtn','cfLobbyMicBtn','cfName','cfToken','cfCreateBtn','cfJoinBtn','cfLobbyStatus',
  'cfControls','cfControlsHome','cfFilterRow','cfBright','cfContrast','cfSat','cfAdjReset','cfOverlayRow',
  'cfMirrorRow','cfFxSelect','cfQualityRow','cfCamSelect','cfMicSelect',
  'cfMeeting','cfRoomName','cfCount','cfTimer','cfCopyToken','cfCopyLink','cfLayoutBtn','cfFullBtn',
  'cfGrid','cfSide','cfChatList','cfChatInput','cfChatSend','cfPeople','cfMuteAll','cfFxHost',
  'cfMicBtn','cfCamBtn','cfShareBtn','cfHandBtn','cfReactBtn','cfReactBar','cfFxBtn','cfChatBtn','cfChatBadge',
  'cfPeopleBtn','cfLeaveBtn','cfStatus','cfToasts'
].forEach(id => { el[id.charAt(2).toLowerCase() + id.slice(3)] = $(id); });

const settings = {
  quality: '540p', filter: 'none', bright: 1, contrast: 1, sat: 1,
  overlay: 'none', mirror: true, fx: 'none', muted: false, camOn: true,
  videoDev: '', audioDev: ''
};

let socket = null;  
let src = null;       
let S = null;         
let busy = false;
const tiles = new Map();       
const analysers = new Map();  
const pendingIce = new Map();   


function setStatus(node, text, kind){
  node.textContent = text;
  node.className = 'stream-status' + (kind ? ' ' + kind : '');
  if(node === el.status && kind === 'warn' && S && S.active) toast(text, 'warn', 5000);
}

function toast(text, kind, ms){
  if(!el.toasts) return null;
  const t = document.createElement('div');
  t.className = 'cf-toast' + (kind ? ' ' + kind : '');
  const ic = { join: 'fa-user-plus', leave: 'fa-user-minus', warn: 'fa-triangle-exclamation', on: 'fa-circle-check' }[kind] || 'fa-bell';
  const i = document.createElement('i');
  i.className = 'fa-solid ' + ic;
  const sp = document.createElement('span');
  sp.textContent = text;
  t.appendChild(i); t.appendChild(sp);
  el.toasts.appendChild(t);
  while(el.toasts.querySelectorAll('.cf-toast:not(.req)').length > 4){
    const old = el.toasts.querySelector('.cf-toast:not(.req)');
    if(old) old.remove(); else break;
  }
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 350);
  }, ms || 3500);
  return t;
}

const reqCards = new Map();
function removeRequest(key){
  const c = reqCards.get(key);
  if(c){ c.remove(); reqCards.delete(key); }
}
function showRequest(key, icon, text, yesLabel, noLabel, onAnswer){
  removeRequest(key);
  const c = document.createElement('div');
  c.className = 'cf-toast req';
  const row = document.createElement('div');
  row.className = 'cf-req-text';
  const i = document.createElement('i');
  i.className = 'fa-solid ' + icon;
  const sp = document.createElement('span');
  sp.textContent = text;
  row.appendChild(i); row.appendChild(sp);
  const acts = document.createElement('div');
  acts.className = 'cf-req-actions';
  const no = document.createElement('button');
  no.type = 'button'; no.className = 'btn outline cf-mini'; no.textContent = noLabel;
  const yes = document.createElement('button');
  yes.type = 'button'; yes.className = 'btn cf-mini'; yes.textContent = yesLabel;
  no.onclick = () => { removeRequest(key); onAnswer(false); };
  yes.onclick = () => { removeRequest(key); onAnswer(true); };
  acts.appendChild(no); acts.appendChild(yes);
  c.appendChild(row); c.appendChild(acts);
  el.toasts.appendChild(c);
  reqCards.set(key, c);
}
function clearRequests(){ [...reqCards.keys()].forEach(removeRequest); }

let holdEl = null;
function hideHold(){
  if(holdEl){ holdEl.remove(); holdEl = null; }
}

function showHold(opts){
  hideHold();
  const wrap = document.createElement('div');
  wrap.className = 'cf-hold';
  const card = document.createElement('div');
  card.className = 'cf-hold-card';
  const ic = document.createElement('div');
  ic.className = 'cf-hold-ic' + (opts.done ? ' done' : '');
  ic.innerHTML = opts.icon ? '<i class="fa-solid ' + opts.icon + '"></i>'
  : (opts.done ? '<i class="fa-solid fa-check"></i>' : '<i class="fa-solid fa-circle-notch fa-spin"></i>');
  if(opts.icon && opts.warn) ic.classList.add('warn');
  const h = document.createElement('h4');
  h.textContent = opts.title;
  const p = document.createElement('p');
  p.textContent = opts.text || '';
  const acts = document.createElement('div');
  acts.className = 'cf-hold-actions';
  (opts.actions || []).forEach(a => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn' + (a.primary ? '' : ' outline') + (a.danger ? ' cf-danger' : '');
    b.textContent = a.label;
    b.onclick = a.onClick;
    acts.appendChild(b);
  });
  card.appendChild(ic); card.appendChild(h); card.appendChild(p); card.appendChild(acts);
  wrap.appendChild(card);
  (S && S.active ? el.meeting : el.lobby).appendChild(wrap);
  holdEl = wrap;
}
function initial(n){ return (String(n || '?').trim().charAt(0) || '?').toUpperCase(); }
function fmtTime(ms){
  const s = Math.floor(ms / 1000), p = n => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  return (h ? p(h) + ':' : '') + p(m) + ':' + p(s % 60);
}
function randomRoom(){ return Math.random().toString(36).substring(2, 10); }
function cleanRoom(v){ return String(v || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32); }
function copyText(text, okMsg){
  const done = () => {
    setStatus(S ? el.status : el.lobbyStatus, okMsg, 'on');
    if(S && S.active) toast(okMsg, 'on');
  };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(done).catch(() => window.prompt('Copy this:', text));
  }else{
    window.prompt('Copy this:', text);
  }
}
function waitForVideo(v, ms){
  return new Promise(resolve => {
    const t0 = Date.now();
    (function check(){
      if(v.videoWidth || Date.now() - t0 > (ms || 3000)) resolve();
      else setTimeout(check, 50);
    })();
  });
}
function makeVideo(){
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  return v;
}

async function createSource(){
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  try{ ac.resume(); }catch(e){}

  const dest = ac.createMediaStreamDestination();
  const master = ac.createGain();      
  const mediaGain = ac.createGain();   
  const micGain = ac.createGain();    
  const fxIn = ac.createGain();
  const meter = ac.createAnalyser();
  meter.fftSize = 512;
  const meterBuf = new Uint8Array(meter.fftSize);
  master.gain.value = settings.muted ? 0 : 1;
  mediaGain.connect(master);
  micGain.connect(master);
  master.connect(dest);
  master.connect(meter);

  let fxNodes = [], oscs = [];
  function setFx(name){
    try{ fxIn.disconnect(); }catch(e){}
    oscs.forEach(o => { try{ o.stop(); }catch(e){} });
    fxNodes.forEach(n => { try{ n.disconnect(); }catch(e){} });
    oscs = []; fxNodes = [];
    if(name === 'echo'){
      const delay = ac.createDelay(1); delay.delayTime.value = 0.28;
      const fb = ac.createGain(); fb.gain.value = 0.4;
      const wet = ac.createGain(); wet.gain.value = 0.6;
      fxIn.connect(micGain);
      fxIn.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(micGain);
      fxNodes.push(delay, fb, wet);
    }else if(name === 'robot'){
      const ring = ac.createGain(); ring.gain.value = 0;
      const osc = ac.createOscillator(); osc.type = 'sine'; osc.frequency.value = 55;
      osc.connect(ring.gain); osc.start();
      fxIn.connect(ring); ring.connect(micGain);
      fxNodes.push(ring); oscs.push(osc);
    }else if(name === 'deep'){
      const low = ac.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 220; low.gain.value = 12;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
      const g = ac.createGain(); g.gain.value = 0.9;
      fxIn.connect(low); low.connect(lp); lp.connect(g); g.connect(micGain);
      fxNodes.push(low, lp, g);
    }else if(name === 'radio'){
      const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 450;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
      const shaper = ac.createWaveShaper();
      const k = 20, n = 256, curve = new Float32Array(n);
      for(let i = 0; i < n; i++){
        const x = i * 2 / n - 1;
        curve[i] = (3 + k) * x * 20 * Math.PI / 180 / (Math.PI + k * Math.abs(x));
      }
      shaper.curve = curve;
      fxIn.connect(hp); hp.connect(lp); lp.connect(shaper); shaper.connect(micGain);
      fxNodes.push(hp, lp, shaper);
    }else{
      fxIn.connect(micGain);
    }
  }
  setFx(settings.fx);

  const camV = makeVideo();
  const screenV = makeVideo();
  let camStream = null, micSrc = null, hasCam = false, hasMic = false;
  let view = 'camera', screenStream = null, screenAudio = null;
  let filterCss = '', filterStr = 'none', overlay = settings.overlay, userName = '';
  let adj = { b: settings.bright, c: settings.contrast, s: settings.sat };
  let worker = null, fallbackTimer = null, onShareEnd = null;
  let mirror = settings.mirror, lastAR = 16 / 9, shareKind = 'screen';
  let shareEl = screenV, shareImg = null, shareUrl = null, shareAudio = null;

  async function getMedia(){
    if(!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return null;
    const attempt = async useDev => {
      const v = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
      const a = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
      if(useDev && settings.videoDev) v.deviceId = { exact: settings.videoDev };
      if(useDev && settings.audioDev) a.deviceId = { exact: settings.audioDev };
      const tries = [{ video: v, audio: a }, { video: false, audio: a }, { video: v, audio: false }];
      for(const c of tries){
        try{
          return await navigator.mediaDevices.getUserMedia(c);
        }catch(e){
          console.warn('getUserMedia:', e.name);
          if(e.name === 'NotAllowedError' || e.name === 'SecurityError') return null;
        }
      }
      return null;
    };
    let st = await attempt(true);
    if(!st && (settings.videoDev || settings.audioDev)){  
      settings.videoDev = ''; settings.audioDev = '';
      st = await attempt(false);
    }
    return st;
  }

  async function acquire(){
    if(camStream){ camStream.getTracks().forEach(t => t.stop()); camStream = null; }
    if(micSrc){ try{ micSrc.disconnect(); }catch(e){} micSrc = null; }
    camV.srcObject = null;
    hasCam = false; hasMic = false;
    const st = await getMedia();
    if(!st) return;
    camStream = st;
    const vt = st.getVideoTracks(), at = st.getAudioTracks();
    if(vt.length){
      camV.srcObject = new MediaStream(vt);
      try{ await camV.play(); await waitForVideo(camV); }catch(e){}
      hasCam = true;
    }
    if(at.length){
      micSrc = ac.createMediaStreamSource(new MediaStream(at));
      micSrc.connect(fxIn);
      hasMic = true;
    }
  }
  await acquire();

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  function shareSize(){
    if(shareImg) return [shareImg.naturalWidth, shareImg.naturalHeight];
    return shareEl && shareEl.videoWidth ? [shareEl.videoWidth, shareEl.videoHeight] : [0, 0];
  }
  function applySize(){
    let q = QUALITY[settings.quality] || QUALITY['540p'];
    if(view === 'screen' && q.h < 720) q = QUALITY['720p'];   
    let vw = 0, vh = 0;
    const sz = shareSize();
    if(view === 'screen' && sz[0]){ vw = sz[0]; vh = sz[1]; }
    else if(settings.camOn && hasCam && camV.videoWidth){ vw = camV.videoWidth; vh = camV.videoHeight; lastAR = vw / vh; }
    if(!vw || !vh){ vw = lastAR * 1000; vh = 1000; }
    const land = vw >= vh;
    const bw = land ? q.w : q.h, bh = land ? q.h : q.w;
    const k = Math.min(bw / vw, bh / vh);
    const even = n => Math.max(2, Math.round(n / 2) * 2);
    const W = even(vw * k), H = even(vh * k);
    if(canvas.width !== W || canvas.height !== H){ canvas.width = W; canvas.height = H; }
  }
  function rebuildFilter(){
    const extra =
      (adj.b !== 1 ? ' brightness(' + adj.b + ')' : '') +
      (adj.c !== 1 ? ' contrast(' + adj.c + ')' : '') +
      (adj.s !== 1 ? ' saturate(' + adj.s + ')' : '');
    filterStr = (filterCss + extra).trim() || 'none';
  }
  function drawCover(v, W, H){
    const vw = v.videoWidth, vh = v.videoHeight;
    if(!vw || !vh) return;
    const s = Math.max(W / vw, H / vh), sw = W / s, sh = H / s;
    ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
  }
  function drawContain(v, W, H){
  const vw = v.videoWidth || v.naturalWidth, vh = v.videoHeight || v.naturalHeight;
  if(!vw || !vh) return;
  const s = Math.min(W / vw, H / vh), dw = vw * s, dh = vh * s;
  ctx.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }
  function placeholder(x, y, W, H){
    const g = ctx.createLinearGradient(x, y, x + W, y + H);
    g.addColorStop(0, '#ffb3d1'); g.addColorStop(1, '#e6408a');
    ctx.fillStyle = g; ctx.fillRect(x, y, W, H);
    const r = Math.round(Math.min(W, H) * 0.2);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.beginPath(); ctx.arc(x + W / 2, y + H / 2, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = '700 ' + Math.round(r * 1.1) + 'px Poppins, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(initial(userName), x + W / 2, y + H / 2 + r * 0.05);
  }
  function decor(W, H){
    if(overlay === 'vignette'){
      const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.95);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }else if(overlay === 'glow'){
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const g = ctx.createRadialGradient(W / 2, H * 0.4, H * 0.1, W / 2, H / 2, H * 0.9);
      g.addColorStop(0, 'rgba(255,190,220,0.35)'); g.addColorStop(1, 'rgba(255,120,180,0.05)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }else if(overlay === 'blush'){
      const b = Math.round(H * 0.035);
      ctx.lineWidth = b * 2; ctx.strokeStyle = '#ff8fb8'; ctx.strokeRect(0, 0, W, H);
      ctx.lineWidth = Math.max(2, b * 0.25); ctx.strokeStyle = '#fff';
      ctx.strokeRect(b * 1.4, b * 1.4, W - b * 2.8, H - b * 2.8);
    }
  }
  function roundRectPath(x, y, w, h, r){
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function bubble(W, H, camShown){
    const ar = camShown ? camV.videoWidth / camV.videoHeight : lastAR;
    const maxW = W * (W < H ? 0.36 : 0.24), maxH = H * 0.3;
    const bw = Math.round(Math.min(maxW, maxH * ar)), bh = Math.round(bw / ar);
    const m = Math.round(Math.min(W, H) * 0.03);
    const x = W - bw - m, y = H - bh - m;
    const rad = Math.max(4, Math.round(Math.min(bw, bh) * 0.08));
    ctx.save();
    roundRectPath(x, y, bw, bh, rad);
    ctx.clip();
    if(camShown){
      if(FILTER_OK) ctx.filter = filterStr;
      ctx.drawImage(camV, x, y, bw, bh);
      ctx.filter = 'none';
    }else{
      placeholder(x, y, bw, bh);
    }
    ctx.restore();
    ctx.filter = 'none';
    ctx.lineWidth = Math.max(2, Math.round(Math.min(bw, bh) * 0.03)); ctx.strokeStyle = '#fff';
    roundRectPath(x, y, bw, bh, rad);
    ctx.stroke();
  }
  function draw(){
    applySize();
    const W = canvas.width, H = canvas.height;
    ctx.filter = 'none';
    ctx.fillStyle = '#1b0f16'; ctx.fillRect(0, 0, W, H);
    const camShown = settings.camOn && hasCam && camV.videoWidth;
    if(view === 'screen' && shareSize()[0]){
      drawContain(shareImg || shareEl, W, H);     
      bubble(W, H, !!camShown);
    }else if(camShown){
      ctx.save();
      if(mirror){ ctx.translate(W, 0); ctx.scale(-1, 1); }  
      if(FILTER_OK) ctx.filter = filterStr;
      drawContain(camV, W, H);
      ctx.restore();
      ctx.filter = 'none';
      decor(W, H);
    }else{
      placeholder(0, 0, W, H);
    }
    ctx.filter = 'none';
  }

  function setFilter(id){
    const f = FILTERS.find(x => x.id === id);
    filterCss = f ? f.css : '';
    rebuildFilter();
  }
  function setAdjust(b, c, s){ adj = { b, c, s }; rebuildFilter(); }
  setFilter(settings.filter);
  rebuildFilter();
  applySize();
  draw();

  function stopShare(silent){
    if(view !== 'screen') return;
    view = 'camera';
    if(screenStream){
      screenStream.getTracks().forEach(t => { t.onended = null; t.stop(); });
      screenStream = null;
    }
    if(screenAudio){ try{ screenAudio.disconnect(); }catch(e){} screenAudio = null; }
    screenV.srcObject = null;
      if(shareAudio){ try{ shareAudio.disconnect(); }catch(e){} shareAudio = null; }
      if(shareEl && shareEl !== screenV){ try{ shareEl.pause(); shareEl.removeAttribute('src'); shareEl.load(); }catch(e){} }
      if(shareUrl){ URL.revokeObjectURL(shareUrl); shareUrl = null; }
      shareEl = screenV; shareImg = null;
    const vt = out.getVideoTracks()[0];
    if(vt) vt.contentHint = '';
    applySize();
    if(!silent && onShareEnd) onShareEnd();
  }

function pickMedia(){
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*,video/*';
    inp.style.display = 'none';
    inp.onchange = () => { resolve(inp.files && inp.files[0] || null); inp.remove(); };
    inp.addEventListener('cancel', () => { resolve(null); inp.remove(); });
    document.body.appendChild(inp);
    inp.click();
  });
}

  async function shareMedia(){
    const file = await pickMedia();
    if(!file){ const e = new Error('cancelled'); e.name = 'AbortError'; throw e; }
    const url = URL.createObjectURL(file);
    let img = null, vid = null;
    try{
      if(file.type.startsWith('image/')){
        img = new Image();
        img.src = url;
        await img.decode();
      }else{
        vid = makeVideo();
        vid.muted = false;
        vid.loop = true;
        vid.src = url;
        await new Promise((res, rej) => { vid.onloadedmetadata = res; vid.onerror = () => rej(new Error('unsupported media')); });
        const node = ac.createMediaElementSource(vid);
        node.connect(mediaGain);
        node.connect(ac.destination);
        shareAudio = node;
        try{ await vid.play(); }catch(e){ vid.muted = true; await vid.play(); }
        await waitForVideo(vid);
      }
    }catch(err){
      URL.revokeObjectURL(url);
      throw err;
    }
    if(view === 'screen') stopShare(true);
    shareUrl = url;
    shareImg = img;
    shareEl = vid || screenV;
    view = 'screen';
    const vt = out.getVideoTracks()[0];
    if(vt) vt.contentHint = 'detail';
    applySize();
    return 'media';
  }
  async function shareScreen(){
    const md = navigator.mediaDevices;
    shareKind = 'screen';
    if(MEDIA_ONLY || !(md && md.getDisplayMedia)){ shareKind = 'media'; return shareMedia(); }
    let st = null;
    try{
      st = await md.getDisplayMedia({ video: true, audio: true });
    }catch(e){
      if(e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) throw e;
      st = await md.getDisplayMedia({ video: true });
    }
    if(view === 'screen') stopShare(true);
    screenStream = st;
    shareEl = screenV;
    screenV.srcObject = new MediaStream(st.getVideoTracks());
    if(st.getAudioTracks().length){
      screenAudio = ac.createMediaStreamSource(new MediaStream(st.getAudioTracks()));
      screenAudio.connect(mediaGain);
    }
    await screenV.play();
    await waitForVideo(screenV);
    st.getVideoTracks()[0].onended = () => { if(view === 'screen') stopShare(); };
    view = 'screen';
    const vt = out.getVideoTracks()[0];
    if(vt) vt.contentHint = 'detail';
    applySize();
    return shareKind;
  }

  const cleanup = () => {
    stopShare(true);
    if(worker){ try{ worker.terminate(); }catch(e){} worker = null; }
    if(fallbackTimer){ clearInterval(fallbackTimer); fallbackTimer = null; }
    oscs.forEach(o => { try{ o.stop(); }catch(e){} });
    camV.srcObject = null;
    if(camStream) camStream.getTracks().forEach(t => t.stop());
    try{ ac.close(); }catch(e){}
  };

  try{
    const blob = new Blob(['setInterval(function(){ postMessage(0); }, 33);'], { type: 'application/javascript' });
    worker = new Worker(URL.createObjectURL(blob));
    worker.onmessage = draw;
  }catch(e){
    fallbackTimer = setInterval(draw, 33);
  }

  const out = canvas.captureStream(30);
  dest.stream.getAudioTracks().forEach(t => out.addTrack(t));

  return {
    ac,
    stream: out,
    cleanup,
    info: () => ({ cam: hasCam, mic: hasMic }),
    ctl: {
      setFilter,
      setAdjust,
      setOverlay(id){ overlay = id; },
      setQuality(){ applySize(); },
      setFx,
      setMuted(m){ master.gain.value = m ? 0 : 1; },
      setCamOn(){ /* dibaca langsung dari settings.camOn di draw() */ },
      setMirror(m){ mirror = !!m; },
      setName(n){ userName = n || ''; },
      setHandlers(h){ onShareEnd = h.onShareEnd || null; },
      view: () => view,
      shareScreen,
      stopShare,
      reacquire: acquire,
      level(){
        meter.getByteTimeDomainData(meterBuf);
        let sum = 0;
        for(let i = 0; i < meterBuf.length; i++){ const v = (meterBuf[i] - 128) / 128; sum += v * v; }
        return Math.sqrt(sum / meterBuf.length);
      },
      activeDevices(){
        const v = camStream && camStream.getVideoTracks()[0], a = camStream && camStream.getAudioTracks()[0];
        return {
          video: v ? (v.getSettings().deviceId || '') : '',
          audio: a ? (a.getSettings().deviceId || '') : ''
        };
      }
    }
  };
}

let overlayTimer = null;
function setLine(p, info){
  p.className = 'status-line ' + (info.kind || 'off');
  p.querySelector('i').className = 'fa-solid ' + info.icon;
  p.querySelector('.txt').textContent = info.text;
}

function showOverlay(cam, mic, hideMs){
  clearTimeout(overlayTimer);
  el.statusOverlay.classList.remove('hide');
  setLine(el.camLine, cam);
  setLine(el.micLine, mic);
  if(hideMs) overlayTimer = setTimeout(() => el.statusOverlay.classList.add('hide'), hideMs);
}
function setBoxState(state){   
  el.previewBox.classList.toggle('idle', state === 'idle');
  el.previewBox.classList.toggle('denied', state === 'denied');
}
function resetLobbyUI(){
  el.previewVideo.srcObject = null;
  setBoxState('idle');
  showOverlay({ icon: 'fa-camera', text: 'Camera not connected yet' },
              { icon: 'fa-microphone', text: 'Microphone not connected yet' }, 0);
  el.openCamBtn.style.display = '';
  el.openCamBtn.disabled = false;
  el.lobbyCamBtn.style.display = 'none';
  el.lobbyMicBtn.style.display = 'none';
  el.levelBar.style.width = '0';
  refreshMediaButtons();
}
function setLobbyBusy(b){
  el.createBtn.disabled = b;
  el.joinBtn.disabled = b;
}

function attachSource(s){
  src = s;
  src.ctl.setName(el.name.value.trim());
  src.ctl.setHandlers({ onShareEnd: () => { if(S && S.active) afterShareChange(); } });
  el.previewVideo.srcObject = src.stream;
  el.previewVideo.muted = true;
  refreshLocalMirror();
}

function closeSource(){
  if(!src) return;
  const s = src;
  src = null;
  try{ s.cleanup(); }catch(e){}
  s.stream.getTracks().forEach(t => t.stop());
  el.previewVideo.srcObject = null;
}

async function turnOnCamera(){
  if(src) return;
  if(!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)){
    setBoxState('denied');
    showOverlay({ icon: 'fa-camera', text: 'Camera needs https — open the https:// address', kind: 'warn' },
                { icon: 'fa-microphone', text: 'Microphone needs https too', kind: 'warn' }, 0);
    return;
  }
  el.openCamBtn.disabled = true;
  showOverlay({ icon: 'fa-camera', text: 'Please allow camera access in your browser…', kind: 'warn' },
              { icon: 'fa-microphone', text: 'Please allow microphone access…', kind: 'warn' }, 0);
  let s = null;
  try{ s = await createSource(); }catch(err){ console.warn(err); }
  el.openCamBtn.disabled = false;
  const inf = s ? s.info() : { cam: false, mic: false };
  if(!s || (!inf.cam && !inf.mic)){
    if(s){ s.cleanup(); s.stream.getTracks().forEach(t => t.stop()); }
    setBoxState('denied');
    showOverlay({ icon: 'fa-camera', text: 'Camera access blocked or not found', kind: 'warn' },
                { icon: 'fa-microphone', text: 'Microphone access blocked or not found', kind: 'warn' }, 0);
    setStatus(el.lobbyStatus, 'could not open camera / mic — allow access in the browser, then press Turn On Camera again. you can still join without them.', 'warn');
    return;
  }
  attachSource(s);
  setBoxState('live');
  el.openCamBtn.style.display = 'none';
  el.lobbyCamBtn.style.display = '';
  el.lobbyMicBtn.style.display = '';
  showOverlay(
    inf.cam ? { icon: 'fa-camera', text: 'Camera connected', kind: 'on' }
            : { icon: 'fa-camera', text: 'No camera found — you will show as an avatar', kind: 'warn' },
    inf.mic ? { icon: 'fa-microphone', text: 'Microphone connected', kind: 'on' }
            : { icon: 'fa-microphone', text: 'No microphone found', kind: 'warn' },
    6000);
  populateDevices();
  refreshMediaButtons();
  setStatus(el.lobbyStatus, 'looking good ♡ pick a filter, then create or join a room.');
}

function fillSelect(sel, devs, label){
  const cur = sel.value;
  sel.textContent = '';
  if(!devs.length){
    const o = document.createElement('option');
    o.textContent = 'No ' + label.toLowerCase() + ' found';
    o.value = '';
    sel.appendChild(o);
    return;
  }
  devs.forEach((d, i) => {
    const o = document.createElement('option');
    o.value = d.deviceId;
    o.textContent = d.label || (label + ' ' + (i + 1));
    sel.appendChild(o);
  });
  if([...sel.options].some(o => o.value === cur)) sel.value = cur;
}
async function populateDevices(){
  if(!(navigator.mediaDevices && navigator.mediaDevices.enumerateDevices)) return;
  try{
    const list = await navigator.mediaDevices.enumerateDevices();
    fillSelect(el.camSelect, list.filter(d => d.kind === 'videoinput'), 'Camera');
    fillSelect(el.micSelect, list.filter(d => d.kind === 'audioinput'), 'Microphone');
    if(src){
      const act = src.ctl.activeDevices();
      if(act.video) el.camSelect.value = act.video;
      if(act.audio) el.micSelect.value = act.audio;
    }
  }catch(e){ console.warn(e); }
}
async function switchDevice(){
  if(!src) return;
  settings.videoDev = el.camSelect.value;
  settings.audioDev = el.micSelect.value;
  try{
    await src.ctl.reacquire();
    const inf = src.info();
    if(!S) showOverlay(
      inf.cam ? { icon: 'fa-camera', text: 'Camera connected', kind: 'on' } : { icon: 'fa-camera', text: 'No camera found', kind: 'warn' },
      inf.mic ? { icon: 'fa-microphone', text: 'Microphone connected', kind: 'on' } : { icon: 'fa-microphone', text: 'No microphone found', kind: 'warn' },
      4000);
  }catch(e){ console.warn(e); }
}

function setBtn(btn, on, iconOn, iconOff, title){
  btn.classList.toggle('off', !on);
  btn.querySelector('i').className = 'fa-solid ' + (on ? iconOn : iconOff);
  btn.title = title;
}
function refreshMediaButtons(){
  const camOn = settings.camOn, micOn = !settings.muted;
  [el.lobbyCamBtn, el.camBtn].forEach(b => setBtn(b, camOn, 'fa-video', 'fa-video-slash', camOn ? 'Turn camera off (V)' : 'Turn camera on (V)'));
  [el.lobbyMicBtn, el.micBtn].forEach(b => setBtn(b, micOn, 'fa-microphone', 'fa-microphone-slash', micOn ? 'Mute (M)' : 'Unmute (M)'));
  el.shareBtn.classList.toggle('active', !!(src && src.ctl.view() === 'screen'));
  el.handBtn.classList.toggle('active', !!(S && S.me.hand));
}

function refreshLocalMirror(){
  if(src) src.ctl.setMirror(settings.mirror);
}
function sendMedia(){
  if(socket && S && S.active){
    socket.emit('media-status', { camera: S.me.camera, microphone: S.me.microphone, sharing: S.me.sharing });
  }
}
function toggleMic(){
  if(!src) return;
  settings.muted = !settings.muted;
  src.ctl.setMuted(settings.muted);
  if(S){ S.me.microphone = !settings.muted; sendMedia(); refreshTile('local'); refreshPeople(); }
  refreshMediaButtons();
}
function toggleCam(){
  if(!src) return;
  settings.camOn = !settings.camOn;
  src.ctl.setCamOn(settings.camOn);
  if(S){ S.me.camera = settings.camOn; sendMedia(); refreshTile('local'); refreshPeople(); }
  refreshMediaButtons();
}
function afterShareChange(){
  if(!S || !src) return;
  const sharing = src.ctl.view() === 'screen';
  S.me.sharing = sharing;
  sendMedia();
  refreshLocalMirror();
  refreshTile('local');
  refreshPeople();
  refreshMediaButtons();
  applyBitrates();
  setStatus(el.status, sharing ? 'you are sharing your screen — everyone can see it now.' : 'stopped sharing your screen.', sharing ? 'on' : '');
}

async function startShare(){
  if(!src || !S) return;
  let kind = 'screen';
  try{
    kind = await src.ctl.shareScreen();
  }catch(err){
    console.warn(err);
    setStatus(el.status, MEDIA_ONLY ? 'no media was chosen, so nothing is being shared.' : 'screen share was cancelled, or is not supported here.', 'warn');
    return;
  }
  afterShareChange();
  if(kind === 'media') toast('sharing media from your phone — tap the share button again to stop.', 'on', 4500);
}

function toggleShare(){
  if(!src || !S) return;
  if(src.ctl.view() === 'screen'){ src.ctl.stopShare(); return; }
  if(S.shareReq) return;
  if(MEDIA_ONLY){
    showHold({
      icon: 'fa-photo-film',
      title: 'share media from your phone',
      text: 'phones can’t share the whole screen from the browser, so you can only share a photo or video from your gallery. to share your real screen, join from a laptop.',
      actions: [
        { label: 'Continue', primary: true, onClick: () => { hideHold(); requestShare(); } },
        { label: 'Cancel', onClick: hideHold }
      ]
    });
    return;
  }
  requestShare();
}
function requestShare(){
  if(!src || !S) return;
  if(isHost()){ startShare(); return; }
  if(S.shareReq) return;
  S.shareReq = 'pending';
  socket.emit('share-request');
  showHold({
    title: 'waiting for the host…',
    text: 'screen sharing needs the host’s approval first.',
    actions: [{ label: 'Cancel', onClick: () => { S.shareReq = null; socket.emit('share-cancel'); hideHold(); } }]
  });
}

function onShareApproved(){
  if(!S || !S.shareReq) return;
  S.shareReq = 'approved';
  showHold({
    title: 'the host allowed it ♡',
    text: MEDIA_ONLY ? 'tap the button, then choose a photo or video to share.' : 'tap the button, then choose the screen or window to share.',
    done: true,
    actions: [
      { label: MEDIA_ONLY ? 'Choose media' : 'Share screen', primary: true, onClick: () => { hideHold(); S.shareReq = null; startShare(); } },
      { label: 'Cancel', onClick: () => { S.shareReq = null; hideHold(); } }
    ]
  });
}

function toggleHand(){
  if(!S) return;
  S.me.hand = !S.me.hand;
  socket.emit('hand', { raised: S.me.hand });
  refreshTile('local');
  refreshPeople();
  refreshMediaButtons();
  sysChat(S.me.hand ? 'you raised your hand' : 'you lowered your hand');
}

if(window.BlushSession){
  window.BlushSession.register('conference', {
    label: 'conference',
    busy: () => !!S,
    release: () => { if(!S && src){ closeSource(); resetLobbyUI(); } }
  });
}

let netInfo = null;
async function loadNetInfo(){
  try{
    const r = await fetch('/api/network', { cache: 'no-store' });
    if(r.ok) netInfo = await r.json();
  }catch(e){ /* server statis / offline: pakai origin saat ini */ }
}
function inviteBase(){
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i.test(location.hostname);
  if(!local) return location.origin;
  if(netInfo){
    if(netInfo.publicUrl) return netInfo.publicUrl;
    if(netInfo.urls && netInfo.urls.length) return netInfo.urls[0];
  }
  return location.origin;
}

async function ensureSocket(){
  if(typeof io === 'undefined') throw new Error('no-io');
  if(!socket){ socket = io('/conference'); bindSocket(socket); }
  if(socket.connected) return socket;
  await new Promise((resolve, reject) => {
    const ok = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(() => { socket.off('connect', ok); reject(new Error('timeout')); }, 7000);
    socket.once('connect', ok);
  });
  return socket;
}

function newSession(name){
  return {
    active: false, name, room: '', hostId: null,
    me: { id: null, name, camera: settings.camOn, microphone: !settings.muted, sharing: false, hand: false },
    users: new Map(), peers: new Map(),
    pinned: null, autoPin: null, layout: 'grid', prevLayout: 'grid', speaker: null, cand: null, candN: 0,
    sideTab: 'chat', unread: 0, t0: 0, timer: null, netTimer: null, lost: false
  };
}

function cancelJoin(){
  if(socket) socket.emit('cancel-join');
  hideHold();
  S = null;
  busy = false;
  setLobbyBusy(false);
  setStatus(el.lobbyStatus, 'join request cancelled.');
}

async function enterRoom(create){
  if(busy) return;
  const name = el.name.value.trim().slice(0, 30);
  if(!name){
    setStatus(el.lobbyStatus, 'enter your name first, so everyone knows who you are.', 'warn');
    el.name.focus();
    return;
  }
  let room = cleanRoom(el.token.value);
  if(!room && !create){
    setStatus(el.lobbyStatus, 'enter a room token first, or press Create Room.', 'warn');
    el.token.focus();
    return;
  }
  if(!room) room = randomRoom();
  busy = true;
  setLobbyBusy(true);
  try{ localStorage.setItem('blush-name', name); }catch(e){}
  try{
    setStatus(el.lobbyStatus, 'connecting…');
    if(!src) await turnOnCamera();
    if(!src){                    
      attachSource(await createSource());
      setBoxState('live');
    }
    const s = await ensureSocket();
    src.ctl.setName(name);
    S = newSession(name);
    el.token.value = room;
    s.emit('join-room', { roomId: room, userName: name, create: !!create });
  }catch(err){
    console.warn(err);
    busy = false;
    setLobbyBusy(false);
    S = null;
    setStatus(el.lobbyStatus, NO_SERVER_MSG, 'warn');
    if(socket){ socket.disconnect(); socket = null; }
  }
}

const SESSION_KEY = 'blush-cf-session';
function saveSession(){
  if(!S || !S.room || !S.rejoinToken) return;
  try{ sessionStorage.setItem(SESSION_KEY, JSON.stringify({ room: S.room, name: S.name, token: S.rejoinToken })); }catch(e){}
}
function clearSession(){ try{ sessionStorage.removeItem(SESSION_KEY); }catch(e){} }
async function resumeSession(){
  let d = null;
  try{ d = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); }catch(e){}
  if(!d || !d.room || !d.token || !d.name) return;
  busy = true;
  setLobbyBusy(true);
  el.name.value = d.name;
  el.token.value = d.room;
  let cancelled = false;
  showHold({
    title: 'reconnecting…',
    text: 'putting you back in room "' + d.room + '". this only takes a moment.',
    actions: [{ label: 'Cancel', onClick: () => {
      cancelled = true;
      clearSession();
      try{ if(socket) socket.emit('leave-room'); }catch(e){}
      hideHold(); S = null; busy = false; setLobbyBusy(false);
      setStatus(el.lobbyStatus, 'you are not in the room.');
    } }]
  });
  try{
    if(!src) await turnOnCamera();
    if(!src && !cancelled){ attachSource(await createSource()); setBoxState('live'); }
    if(cancelled) return;
    const sk = await ensureSocket();
    if(cancelled) return;
    src.ctl.setName(d.name);
    S = newSession(d.name);
    S.rejoinToken = d.token;
    sk.emit('join-room', { roomId: d.room, userName: d.name, create: false, rejoinToken: d.token });
  }catch(err){
    console.warn(err);
    if(cancelled) return;
    clearSession();
    hideHold(); S = null; busy = false; setLobbyBusy(false);
    setStatus(el.lobbyStatus, NO_SERVER_MSG, 'warn');
    if(socket){ socket.disconnect(); socket = null; }
  }
}

function startMeeting(d){
  S.active = true;
  S.waiting = false;
  S.rejoinToken = d.rejoinToken || null;
  document.body.classList.add('in-room');    
  window.scrollTo(0, 0);
  loadNetInfo();
  S.room = d.roomId;
  S.me.id = d.selfId;
  S.hostId = d.hostId;
  S.t0 = Date.now();
  el.roomName.textContent = d.roomId;
  el.lobby.hidden = true;
  el.meeting.hidden = false;
  el.fxHost.appendChild(el.controls);
  el.grid.textContent = '';
  el.chatList.textContent = '';
  ensureTile('local');
  d.users.forEach(u => { S.users.set(u.id, u); ensureTile(u.id); });
  (d.history || []).forEach(m => addChat(m, true));
  setSide('chat', false);
  refreshAll();
  sysChat('you joined room ' + d.roomId);
  d.users.forEach(u => callPeer(u.id)); 
  S.timer = setInterval(() => { el.timer.textContent = fmtTime(Date.now() - S.t0); }, 1000);
  S.netTimer = setInterval(pollStats, 3000);
  sendMedia();
  setStatus(el.status,
    d.users.length ? 'connecting to ' + d.users.length + ' participant' + (d.users.length > 1 ? 's' : '') + '…'
                   : 'room created — share the token and wait for your friends ♡',
    d.users.length ? '' : 'on');
}

function rejoinMeeting(d){
  resetPeers();
  if(d.rejoinToken) S.rejoinToken = d.rejoinToken;
  S.me.id = d.selfId;
  S.hostId = d.hostId;
  d.users.forEach(u => { S.users.set(u.id, u); ensureTile(u.id); });
  refreshAll();
  d.users.forEach(u => callPeer(u.id));
  sendMedia();
  if(S.me.hand) socket.emit('hand', { raised: true });
  setStatus(el.status, 'reconnected ♡', 'on');
}

function resetPeers(){
  S.peers.forEach(p => { p.pc.onconnectionstatechange = null; try{ p.pc.close(); }catch(e){} });
  S.peers.clear();
  [...tiles.keys()].filter(k => k !== 'local').forEach(k => { tiles.get(k).card.remove(); tiles.delete(k); });
  analysers.forEach((a, k) => detachAnalyser(k));
  pendingIce.clear();
  S.users.clear();
  S.pinned = null; S.autoPin = null; S.speaker = null;
}

function askEndConference(){
  showHold({
    icon: 'fa-phone-slash', warn: true,
    title: 'do you want to end the conference?',
    text: 'when the host leaves, the conference ends and everyone is removed from the room.',
    actions: [
      { label: 'End conference', primary: true, danger: true, onClick: endConference },
      { label: 'Cancel', onClick: hideHold }
    ]
  });
}
function endConference(){
  if(!S || !isHost()) return;
  try{ if(socket) socket.emit('end-room'); }catch(e){}
  hideHold();
  leaveMeeting('you ended the conference for everyone.');
}

function onRoomEnded(d){
  if(!S) return;
  if(!S.active){                       
    hideHold(); S = null; busy = false; setLobbyBusy(false);
    setStatus(el.lobbyStatus, (d && d.message) || 'the host ended the conference.', 'warn');
    return;
  }
  S.ended = true;
  clearRequests();
  resetPeers();                        
  refreshAll();
  showHold({
    icon: 'fa-video-slash',
    title: 'the conference has ended',
    text: 'the host ended this conference for everyone. thanks for joining ♡',
    actions: [{ label: 'Back to lobby', primary: true, onClick: () => { hideHold(); leaveMeeting('the host ended the conference.'); } }]
  });
}

function leaveMeeting(msg, kind){
  if(!S) return;
  try{ if(socket) socket.emit('leave-room'); }catch(e){}
  hideHold();
  clearRequests();
  el.toasts.textContent = '';
  document.body.classList.remove('in-room');
  const wasActive = S.active;
  clearInterval(S.timer);
  clearInterval(S.netTimer);
  if(wasActive) resetPeers();
  tiles.forEach(t => t.card.remove());
  tiles.clear();
  el.grid.textContent = '';
  el.controlsHome.appendChild(el.controls);
  el.side.classList.remove('open');
  el.reactBar.classList.remove('show');
  if(document.fullscreenElement) document.exitFullscreen().catch(() => {});
  el.meeting.hidden = true;
  el.lobby.hidden = false;
  S = null;
  busy = false;
  setLobbyBusy(false);
  closeSource();            
  resetLobbyUI();
  setStatus(el.lobbyStatus, msg || 'you left the room.', kind);
  setStatus(el.status, 'create a room or join one with a token — up to 8 people.');
}

function nameOf(key){
  const u = key === 'local' ? S.me : S.users.get(key);
  return u ? u.name : 'Guest';
}

function ensurePeer(id){
  let p = S.peers.get(id);
  if(p) return p;
  ensureTile(id);
  const pc = new RTCPeerConnection(ICE_CONFIG);
  p = { id, pc, offerer: false, retries: 0 };
  S.peers.set(id, p);
  src.stream.getTracks().forEach(t => pc.addTrack(t, src.stream));

  pc.ontrack = e => {
    const t = tiles.get(id);
    const st = e.streams[0];
    if(!t || !st) return;
    if(t.video.srcObject !== st){
      t.video.srcObject = st;
      t.video.play().catch(() => {});
    }
    if(e.track.kind === 'audio') attachAnalyser(id, st);
    t.wait.hidden = true;
  };
  pc.onicecandidate = e => {
    if(e.candidate && socket) socket.emit('ice-candidate', { target: id, candidate: e.candidate });
  };
  pc.onconnectionstatechange = () => {
    const st = pc.connectionState, t = tiles.get(id);
    console.log(id, st);
    if(st === 'connected'){
      if(t) t.wait.hidden = true;
      applyBitrates();
      setStatus(el.status, nameOf(id) + ' connected.', 'on');
    }else if(st === 'failed'){
      if(t){ t.wait.hidden = false; t.wait.querySelector('span').textContent = 'connection failed'; }
      setStatus(el.status, 'connection to ' + nameOf(id) + ' failed. check network / firewall.', 'warn');
      retryIce(p);
    }
  };
  return p;
}

async function callPeer(id){
  const p = ensurePeer(id);
  p.offerer = true;
  try{
    const offer = await p.pc.createOffer();
    await p.pc.setLocalDescription(offer);
    socket.emit('offer', { target: id, sdp: p.pc.localDescription });
  }catch(err){ console.error('offer failed:', err); }
}

async function retryIce(p){
  if(!p.offerer || p.retries >= 2 || !S || !S.peers.has(p.id)) return;
  p.retries++;
  const t = tiles.get(p.id);
  if(t) t.wait.querySelector('span').textContent = 'reconnecting…';
  try{
    const offer = await p.pc.createOffer({ iceRestart: true });
    await p.pc.setLocalDescription(offer);
    socket.emit('offer', { target: p.id, sdp: p.pc.localDescription });
  }catch(err){ console.warn('ice restart failed:', err); }
}

async function flushIce(id, pc){
  const list = pendingIce.get(id) || [];
  pendingIce.delete(id);
  for(const c of list){
    try{ await pc.addIceCandidate(c); }catch(err){ console.warn('ICE error:', err); }
  }
}

function removePeer(id){
  const p = S.peers.get(id);
  if(p){ p.pc.onconnectionstatechange = null; try{ p.pc.close(); }catch(e){} S.peers.delete(id); }
  const t = tiles.get(id);
  if(t){ t.card.remove(); tiles.delete(id); }
  detachAnalyser(id);
  pendingIce.delete(id);
  S.users.delete(id);
  if(S.pinned === id){ S.pinned = null; S.autoPin = null; }
  if(S.speaker === id) S.speaker = null;
}

function applyBitrates(){
  if(!S) return;
  const q = QUALITY[settings.quality] || QUALITY['540p'];
  const n = Math.max(1, S.peers.size);
  const br = Math.max(150000, Math.min(q.br, Math.round(2400000 / n)));
  S.peers.forEach(p => {
    p.pc.getSenders().forEach(snd => {
      if(!snd.track || snd.track.kind !== 'video') return;
      try{
        const prm = snd.getParameters();
        if(!prm.encodings || !prm.encodings.length) prm.encodings = [{}];
        prm.encodings[0].maxBitrate = br;
        snd.setParameters(prm).catch(() => {});
      }catch(e){}
    });
  });
}

async function pollStats(){
  if(!S) return;
  for(const [id, p] of S.peers){
    try{
      const stats = await p.pc.getStats();
      let rtt = null;
      stats.forEach(r => {
        if(r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && typeof r.currentRoundTripTime === 'number') rtt = r.currentRoundTripTime;
      });
      const t = tiles.get(id);
      if(!t) continue;
      const q = rtt === null ? 0 : (rtt < 0.12 ? 3 : (rtt < 0.35 ? 2 : 1));
      t.net.dataset.q = q;
      t.net.title = rtt === null ? 'measuring…' : Math.round(rtt * 1000) + ' ms';
    }catch(e){}
  }
}

function attachAnalyser(id, stream){
  detachAnalyser(id);
  if(!src || !stream.getAudioTracks().length) return;
  try{
    const node = src.ac.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    const an = src.ac.createAnalyser();
    an.fftSize = 512;
    node.connect(an);
    analysers.set(id, { node, an, buf: new Uint8Array(an.fftSize), lv: 0 });
  }catch(e){ console.warn(e); }
}
function detachAnalyser(id){
  const a = analysers.get(id);
  if(!a) return;
  try{ a.node.disconnect(); }catch(e){}
  analysers.delete(id);
}
function monitorTick(){
  if(src && !S){                                   
    el.levelBar.style.width = Math.min(100, Math.round(src.ctl.level() * 380)) + '%';
    return;
  }
  if(!S || !S.active) return;
  const local = tiles.get('local');
  const lvLocal = (src && !settings.muted) ? src.ctl.level() : 0;
  if(local) local.card.classList.toggle('speaking', lvLocal > 0.03);
  let best = null, bestLv = 0.03;
  analysers.forEach((a, id) => {
    a.an.getByteTimeDomainData(a.buf);
    let sum = 0;
    for(let i = 0; i < a.buf.length; i++){ const v = (a.buf[i] - 128) / 128; sum += v * v; }
    a.lv = a.lv * 0.5 + Math.sqrt(sum / a.buf.length) * 0.5;
    const t = tiles.get(id);
    if(t) t.card.classList.toggle('speaking', a.lv > 0.03);
    if(a.lv > bestLv){ best = id; bestLv = a.lv; }
  });
  if(best){
    if(best === S.cand) S.candN++; else { S.cand = best; S.candN = 1; }
    if(S.candN >= 3 && S.speaker !== best){
      S.speaker = best;
      if(S.layout === 'speaker' && !S.pinned) refreshLayout();
    }
  }
}

function ensureTile(key){
  if(tiles.has(key)) return tiles.get(key);
  const local = key === 'local';
  const card = document.createElement('div');
  card.className = 'cf-tile' + (local ? ' local' : '');
  card.dataset.key = key;
  card.innerHTML =
    '<video autoplay playsinline></video>' +
    '<div class="cf-wait"><i class="fa-solid fa-circle-notch fa-spin"></i><span>connecting…</span></div>' +
    '<div class="cf-net" data-q="0"><i></i><i></i><i></i></div>' +
    '<div class="cf-tools">' +
      '<button type="button" class="cf-tbtn" data-act="pin" title="Pin / spotlight"><i class="fa-solid fa-thumbtack"></i></button>' +
      '<button type="button" class="cf-tbtn" data-act="full" title="Fullscreen"><i class="fa-solid fa-expand"></i></button>' +
    '</div>' +
    '<div class="cf-name"><span class="n"></span></div>' +
    '<div class="cf-ind"></div>';
  const t = {
    card,
    video: card.querySelector('video'),
    wait: card.querySelector('.cf-wait'),
    nameEl: card.querySelector('.n'),
    ind: card.querySelector('.cf-ind'),
    net: card.querySelector('.cf-net')
  };
  if(local){
    t.video.muted = true;
    t.video.srcObject = src.stream;
    t.wait.hidden = true;
    t.net.hidden = true;
  }
  tiles.set(key, t);
  el.grid.appendChild(card);
  refreshTile(key);
  refreshLayout();
  return t;
}

function refreshTile(key){
  const t = tiles.get(key);
  if(!t || !S) return;
  const u = key === 'local' ? S.me : S.users.get(key);
  if(!u) return;
  t.nameEl.textContent = key === 'local' ? u.name + ' (you)' : u.name;
  t.card.classList.toggle('sharing', !!u.sharing);
  const badge = (cls, icon, title) => '<span class="cf-badge ' + cls + '" title="' + title + '"><i class="fa-solid ' + icon + '"></i></span>';
  t.ind.innerHTML =
    (u.hand ? badge('hand', 'fa-hand', 'Hand raised') : '') +
    (u.sharing ? badge('', 'fa-display', 'Sharing screen') : '') +
    (!u.camera ? badge('bad', 'fa-video-slash', 'Camera off') : '') +
    (!u.microphone ? badge('bad', 'fa-microphone-slash', 'Muted') : '');
  if(key === 'local') refreshLocalMirror();
}

function refreshLayout(){
  if(!S) return;
  el.grid.dataset.layout = S.layout;
  let spot = null;
  if(S.layout === 'speaker'){
    if(S.pinned && tiles.has(S.pinned)) spot = S.pinned;
    else if(S.speaker && tiles.has(S.speaker)) spot = S.speaker;
    else spot = [...tiles.keys()].find(k => k !== 'local') || 'local';
  }
  S.spot = spot;
  tiles.forEach((t, k) => {
    t.card.classList.toggle('spot', k === spot);
    t.card.classList.toggle('pinned', k === S.pinned);
  });
  el.layoutBtn.innerHTML = S.layout === 'grid'
    ? '<i class="fa-solid fa-table-cells-large"></i> <span class="txt">Grid</span>'
    : '<i class="fa-solid fa-user-large"></i> <span class="txt">Speaker</span>';
  layoutGrid();
}

function fitTiles(n, bx, by, bw, bh, gap, minAR, maxAR){
  const out = [];
  if(!n || bw <= 0 || bh <= 0) return out;
  let best = null;
  for(let cols = 1; cols <= n; cols++){
    const rows = Math.ceil(n / cols);
    const cw = (bw - gap * (cols - 1)) / cols;
    const ch = (bh - gap * (rows - 1)) / rows;
    if(cw < 1 || ch < 1) continue;
    let w = cw, h = ch;
    const ar = cw / ch;
    if(ar < minAR) h = cw / minAR;       
    else if(ar > maxAR) w = ch * maxAR;    
    const area = w * h;
    if(!best || area > best.area * 1.02) best = { cols, rows, cw, ch, w, h, area };
  }
  if(!best) best = { cols: 1, rows: n, cw: bw, ch: bh / n, w: bw, h: bh / n };
  const { cols, rows, cw, ch, w, h } = best;
  for(let i = 0; i < n; i++){
    const r = Math.floor(i / cols), c = i % cols;
    const inRow = (r === rows - 1) ? (n - cols * (rows - 1)) : cols;
    const rowW = inRow * cw + (inRow - 1) * gap;
    const x0 = bx + (bw - rowW) / 2;
    const gridH = rows * ch + (rows - 1) * gap;
    const y0 = by + (bh - gridH) / 2;
    out.push({
      x: Math.floor(x0 + c * (cw + gap) + (cw - w) / 2),
      y: Math.floor(y0 + r * (ch + gap) + (ch - h) / 2),
      w: Math.floor(w), h: Math.floor(h)
    });
  }
  return out;
}

function layoutGrid(){
  if(!S || !S.active) return;
  const g = el.grid;
  const W = g.clientWidth, H = g.clientHeight;
  if(!W || !H) return;
  const keys = [...tiles.keys()];
  const n = keys.length;
  const land = W >= H;
  const gap = W < 560 ? 6 : 10;
  const minAR = land ? 1.2 : 0.6, maxAR = land ? 2.0 : 1.5;
  const rects = new Map();

  if(S.layout === 'speaker' && n > 1 && S.spot && tiles.has(S.spot)){
    const others = keys.filter(k => k !== S.spot);
    const k = others.length;
    if(W >= H * 1.1){                      
      const sw = Math.max(120, Math.min(240, Math.round(W * 0.22)));
      rects.set(S.spot, { x: 0, y: 0, w: W - sw - gap, h: H });
      fitTiles(k, W - sw, 0, sw, H, gap, 1.2, 2.0).forEach((r, i) => rects.set(others[i], r));
    }else{                                  
      const sh = k <= 3 ? Math.max(84, Math.min(130, Math.round(H * 0.2))) : Math.max(120, Math.min(200, Math.round(H * 0.3)));
      rects.set(S.spot, { x: 0, y: 0, w: W, h: H - sh - gap });
      fitTiles(k, 0, H - sh, W, sh, gap, 1.2, 2.0).forEach((r, i) => rects.set(others[i], r));
    }
  }else{
    fitTiles(n, 0, 0, W, H, gap, minAR, maxAR).forEach((r, i) => rects.set(keys[i], r));
  }

  tiles.forEach((t, k) => {
    const r = rects.get(k);
    if(!r) return;
    const st = t.card.style;
    st.left = r.x + 'px'; st.top = r.y + 'px'; st.width = r.w + 'px'; st.height = r.h + 'px';
    if(!t.placed){ t.placed = true; requestAnimationFrame(() => t.card.classList.add('placed')); }  
  });
}

function togglePin(key){
  if(S.pinned === key){
    S.pinned = null;
  }else{
    S.pinned = key;
    if(S.layout === 'grid'){ S.prevLayout = 'grid'; S.layout = 'speaker'; }
  }
  S.autoPin = null;
  refreshLayout();
}

function isHost(){ return !!S && S.hostId === S.me.id; }

function refreshPeople(){
  if(!S) return;
  const all = [S.me, ...S.users.values()];
  el.count.textContent = all.length + (all.length > 1 ? ' people' : ' person');
  el.people.textContent = '';
  all.forEach(u => {
    const row = document.createElement('div');
    row.className = 'cf-person';
    const av = document.createElement('div');
    av.className = 'cf-avatar';
    av.textContent = initial(u.name);
    const nm = document.createElement('div');
    nm.className = 'cf-pname';
    const n = document.createElement('span');
    n.textContent = u === S.me ? u.name + ' (you)' : u.name;
    nm.appendChild(n);
    if(u.id === S.hostId){
      const h = document.createElement('small');
      h.innerHTML = '<i class="fa-solid fa-crown"></i> host';
      nm.appendChild(h);
    }
    const ic = document.createElement('div');
    ic.className = 'cf-pind';
    ic.innerHTML =
      (u.hand ? '<i class="fa-solid fa-hand hand"></i>' : '') +
      (u.sharing ? '<i class="fa-solid fa-display"></i>' : '') +
      (!u.camera ? '<i class="fa-solid fa-video-slash bad"></i>' : '') +
      (!u.microphone ? '<i class="fa-solid fa-microphone-slash bad"></i>' : '');
    row.appendChild(av);
    row.appendChild(nm);
    row.appendChild(ic);
    if(isHost() && u !== S.me){
      const k = document.createElement('button');
      k.type = 'button';
      k.className = 'cf-tbtn dark';
      k.title = 'Remove from room';
      k.dataset.kick = u.id;
      k.innerHTML = '<i class="fa-solid fa-user-xmark"></i>';
      row.appendChild(k);
    }
    el.people.appendChild(row);
  });
  el.muteAll.style.display = (isHost() && S.users.size) ? '' : 'none';
  el.leaveBtn.title = isHost() ? 'End conference' : 'Leave room';
}

function refreshAll(){
  refreshPeople();
  tiles.forEach((t, k) => refreshTile(k));
  refreshLayout();
  refreshMediaButtons();
}

function setSide(tab, open){
  S.sideTab = tab;
  el.side.classList.toggle('open', !!open);
  el.side.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  el.side.querySelectorAll('.cf-tabpane').forEach(p => p.classList.toggle('active', p.dataset.pane === tab));
  el.chatBtn.classList.toggle('active', !!open && tab === 'chat');
  el.peopleBtn.classList.toggle('active', !!open && tab === 'people');
  el.fxBtn.classList.toggle('active', !!open && tab === 'fx');
  if(open && tab === 'chat'){
    S.unread = 0;
    el.chatBadge.style.display = 'none';
    el.chatList.scrollTop = el.chatList.scrollHeight;
  }
}
function toggleSide(tab){
  const open = el.side.classList.contains('open');
  setSide(tab, !(open && S.sideTab === tab));
}

function addChat(m, quiet){
  const list = el.chatList;
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  const row = document.createElement('div');
  const mine = S && m.id === S.me.id;
  row.className = 'cf-msg' + (mine ? ' me' : '');
  const who = document.createElement('div');
  who.className = 'who';
  who.textContent = mine ? 'you' : m.name;
  const tm = document.createElement('span');
  tm.className = 't';
  tm.textContent = new Date(m.time || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  who.appendChild(tm);
  const txt = document.createElement('div');
  txt.textContent = m.text;
  row.appendChild(who);
  row.appendChild(txt);
  list.appendChild(row);
  while(list.children.length > 200) list.removeChild(list.firstChild);
  if(atBottom || mine) list.scrollTop = list.scrollHeight;
  const chatOpen = el.side.classList.contains('open') && S.sideTab === 'chat';
  if(!quiet && !mine && !chatOpen){
    S.unread++;
    el.chatBadge.textContent = S.unread > 9 ? '9+' : S.unread;
    el.chatBadge.style.display = '';
  }
}
function sysChat(text){
  const row = document.createElement('div');
  row.className = 'cf-msg sys';
  row.textContent = text;
  el.chatList.appendChild(row);
  el.chatList.scrollTop = el.chatList.scrollHeight;
}
function sendChat(){
  const text = el.chatInput.value.trim().slice(0, 400);
  if(!text || !socket || !S) return;
  socket.emit('chat-message', { text });
  el.chatInput.value = '';
  el.chatInput.focus();
}

function floatEmoji(emoji, name){
  const f = document.createElement('div');
  f.className = 'cf-float';
  f.style.left = (12 + Math.random() * 70) + '%';
  const e = document.createElement('span');
  e.textContent = emoji;
  const n = document.createElement('small');
  n.textContent = name || '';
  f.appendChild(e);
  f.appendChild(n);
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 2600);
}

function bindSocket(s){
  s.on('disconnect', () => {
    if(S && S.active){
      S.lost = true;
      setStatus(el.status, 'connection to the server was lost — trying to reconnect…', 'warn');
    }else if(S && S.waiting){                       
      hideHold();
      S = null; busy = false;
      setLobbyBusy(false);
      setStatus(el.lobbyStatus, 'connection lost while waiting — press Join Room to try again.', 'warn');
    }
  });
  s.on('connect', () => {
    if(S && S.active && S.lost && !S.ended){
      S.lost = false;
      s.emit('join-room', { roomId: S.room, userName: S.name, create: true, rejoinToken: S.rejoinToken });
    }
  });

  s.on('room-joined', d => {
    busy = false;
    hideHold();
    setLobbyBusy(false);
    if(!S) return;
    if(S.active) rejoinMeeting(d); else startMeeting(d);
  });
  s.on('join-error', d => {
    busy = false;
    hideHold();
    setLobbyBusy(false);
    if(S && S.active){ leaveMeeting(d.message, 'warn'); return; }
    S = null;
    setStatus(el.lobbyStatus, d.message, 'warn');
  });

  s.on('join-waiting', d => {
    if(!S) return;
    S.waiting = true;
    setStatus(el.lobbyStatus, 'waiting for the host to let you in…');
    showHold({
      title: 'waiting for the host…',
      text: 'the host of room "' + (d && d.roomId || S.room) + '" will let you in shortly. keep this page open.',
      actions: [{ label: 'Cancel', onClick: cancelJoin }]
    });
  });
  s.on('join-declined', d => {
    busy = false;
    hideHold();
    setLobbyBusy(false);
    S = null;
    setStatus(el.lobbyStatus, (d && d.message) || 'the host declined your request to join.', 'warn');
  });

  s.on('join-request', d => {
    if(!S || !S.active || !d) return;
    showRequest('join:' + d.id, 'fa-user-plus', d.name + ' wants to join the room', 'Accept', 'Decline',
      ok => s.emit('join-decision', { target: d.id, accept: ok }));
  });
  s.on('join-request-cancel', d => { if(d) removeRequest('join:' + d.id); });
  s.on('share-request', d => {
    if(!S || !S.active || !d) return;
    showRequest('share:' + d.id, 'fa-display', d.name + ' wants to share their screen', 'Allow', 'Decline',
      ok => s.emit('share-decision', { target: d.id, allow: ok }));
  });
  s.on('share-request-cancel', d => { if(d) removeRequest('share:' + d.id); });
  s.on('share-approved', onShareApproved);
  s.on('share-declined', () => {
    if(!S) return;
    S.shareReq = null;
    hideHold();
    toast('the host declined your screen share.', 'warn');
  });

  s.on('user-joined', u => {
    if(!S || !S.active) return;
    S.users.set(u.id, u);
    ensureTile(u.id);
    refreshAll();
    sysChat(u.name + ' joined');
    toast(u.name + ' joined the room', 'join');
  });
  s.on('user-left', d => {
    if(!S || !S.active) return;
    const nm = nameOf(d.id);
    removeRequest('share:' + d.id);
    removePeer(d.id);
    refreshAll();
    applyBitrates();
    sysChat(nm + ' left');
    toast(nm + ' left the room', 'leave');
  });
  s.on('host-changed', d => {
    if(!S) return;
    S.hostId = d.hostId;
    refreshPeople();
    const msg = d.hostId === S.me.id ? 'you are now the host' : nameOf(d.hostId) + ' is now the host';
    sysChat(msg);
    toast(msg);
  });

  s.on('offer', async d => {
    if(!S || !S.active) return;
    if(!S.users.has(d.from)){
      S.users.set(d.from, { id: d.from, name: d.name || 'Guest', camera: true, microphone: true, sharing: false, hand: false });
      refreshAll();
    }
    const p = ensurePeer(d.from);
    try{
      await p.pc.setRemoteDescription(d.sdp);
      await flushIce(d.from, p.pc);
      const answer = await p.pc.createAnswer();
      await p.pc.setLocalDescription(answer);
      s.emit('answer', { target: d.from, sdp: p.pc.localDescription });
    }catch(err){ console.error('offer handling failed:', err); }
  });
  s.on('answer', async d => {
    const p = S && S.peers.get(d.from);
    if(!p) return;
    try{
      await p.pc.setRemoteDescription(d.sdp);
      await flushIce(d.from, p.pc);
    }catch(err){ console.error('answer handling failed:', err); }
  });
  s.on('ice-candidate', async d => {
    if(!S || !d.candidate) return;
    const p = S.peers.get(d.from);
    if(!p || !p.pc.remoteDescription){
      const list = pendingIce.get(d.from) || [];
      list.push(d.candidate);
      pendingIce.set(d.from, list);
      return;
    }
    try{ await p.pc.addIceCandidate(d.candidate); }catch(err){ console.warn('ICE error:', err); }
  });

  s.on('media-status', d => {
    const u = S && S.users.get(d.id);
    if(!u) return;
    const was = u.sharing;
    u.camera = !!d.camera; u.microphone = !!d.microphone; u.sharing = !!d.sharing;
    if(u.sharing && !was){             
      S.prevLayout = S.layout; S.layout = 'speaker'; S.pinned = d.id; S.autoPin = d.id;
      sysChat(u.name + ' is sharing their screen');
    }
    if(!u.sharing && was && S.autoPin === d.id){
      S.pinned = null; S.autoPin = null; S.layout = S.prevLayout;
    }
    refreshTile(d.id);
    refreshPeople();
    refreshLayout();
  });
  s.on('hand', d => {
    const u = S && S.users.get(d.id);
    if(!u) return;
    u.hand = !!d.raised;
    if(u.hand) sysChat(u.name + ' raised their hand');
    refreshTile(d.id);
    refreshPeople();
  });
  s.on('reaction', d => {
    const u = S && S.users.get(d.id);
    floatEmoji(d.emoji, u ? u.name : '');
  });
  s.on('chat-message', d => { if(S && S.active) addChat(d); });
  s.on('force-mute', () => {
    if(!S || settings.muted) return;
    toggleMic();
    sysChat('the host muted everyone');
    setStatus(el.status, 'the host muted everyone. unmute yourself when you want to talk.', 'warn');
  });
  s.on('kicked', () => leaveMeeting('you were removed from the room by the host.', 'warn'));
  s.on('room-ended', onRoomEnded);
}

function makeChips(row, items, isActive, onPick){
  items.forEach(item => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'filter-chip' + (isActive(item) ? ' active' : '');
    b.textContent = item.label;
    b.onclick = () => {
      row.querySelectorAll('.filter-chip').forEach(x => x.classList.toggle('active', x === b));
      onPick(item);
    };
    row.appendChild(b);
  });
}

if(FILTER_OK){
  makeChips(el.filterRow, FILTERS, f => f.id === settings.filter, f => {
    settings.filter = f.id;
    if(src) src.ctl.setFilter(f.id);
  });
}else{
  el.filterRow.innerHTML = '<p class="tiny">this browser does not support live filters (try Chrome / Edge).</p>';
  ['cfBright', 'cfContrast', 'cfSat'].forEach(id => { $(id).disabled = true; });
}
makeChips(el.overlayRow, OVERLAYS, o => o.id === settings.overlay, o => {
  settings.overlay = o.id;
  if(src) src.ctl.setOverlay(o.id);
});
makeChips(el.mirrorRow, [{ id: 'on', label: 'Mirror On' }, { id: 'off', label: 'Mirror Off' }],
  m => (m.id === 'on') === settings.mirror, m => { settings.mirror = m.id === 'on'; refreshLocalMirror(); });
makeChips(el.qualityRow, Object.keys(QUALITY).map(k => ({ id: k, label: k })), q => q.id === settings.quality, q => {
  settings.quality = q.id;
  if(src) src.ctl.setQuality();
  applyBitrates();
});

function onAdjust(){
  settings.bright = parseInt(el.bright.value, 10) / 100;
  settings.contrast = parseInt(el.contrast.value, 10) / 100;
  settings.sat = parseInt(el.sat.value, 10) / 100;
  if(src) src.ctl.setAdjust(settings.bright, settings.contrast, settings.sat);
}
[el.bright, el.contrast, el.sat].forEach(r => r.addEventListener('input', onAdjust));
el.adjReset.onclick = () => {
  el.bright.value = 100; el.contrast.value = 100; el.sat.value = 100;
  onAdjust();
};
el.fxSelect.onchange = () => {
  settings.fx = el.fxSelect.value;
  if(src) src.ctl.setFx(settings.fx);
};
el.camSelect.onchange = switchDevice;
el.micSelect.onchange = switchDevice;
if(navigator.mediaDevices && navigator.mediaDevices.addEventListener){
  navigator.mediaDevices.addEventListener('devicechange', () => { if(src) populateDevices(); });
}

el.openCamBtn.onclick = turnOnCamera;
el.lobbyCamBtn.onclick = toggleCam;
el.lobbyMicBtn.onclick = toggleMic;
el.createBtn.onclick = () => enterRoom(true);
el.joinBtn.onclick = () => enterRoom(false);
[el.name, el.token].forEach(i => i.addEventListener('keydown', e => { if(e.key === 'Enter') enterRoom(!cleanRoom(el.token.value)); }));
el.name.addEventListener('input', () => { if(src) src.ctl.setName(el.name.value.trim()); });

el.micBtn.onclick = toggleMic;
el.camBtn.onclick = toggleCam;
el.shareBtn.onclick = toggleShare;
el.handBtn.onclick = toggleHand;
el.leaveBtn.onclick = () => {
  if(!S) return;
  if(!isHost()){ leaveMeeting('you left the room.'); return; } 
  askEndConference();
};
el.chatBtn.onclick = () => S && toggleSide('chat');
el.peopleBtn.onclick = () => S && toggleSide('people');
el.fxBtn.onclick = () => S && toggleSide('fx');
el.side.addEventListener('click', e => {
  const tab = e.target.closest('[data-tab]');
  if(tab && S){ setSide(tab.dataset.tab, true); return; }
  if(e.target.closest('[data-close]') && S){ setSide(S.sideTab, false); return; }
  const kick = e.target.closest('[data-kick]');
  if(kick && S && isHost()){
    if(window.confirm('Remove ' + nameOf(kick.dataset.kick) + ' from the room?')) socket.emit('kick', { target: kick.dataset.kick });
  }
});
el.muteAll.onclick = () => { if(S && isHost()) socket.emit('mute-all'); };
el.chatSend.onclick = sendChat;
el.chatInput.addEventListener('keydown', e => { if(e.key === 'Enter'){ e.preventDefault(); sendChat(); } });

el.copyToken.onclick = () => S && copyText(S.room, 'room token copied!');
el.copyLink.onclick = () => {
  if(!S) return;
  const url = inviteBase() + '/?room=' + S.room + '#conference';
  const onlyHere = /\/\/(localhost|127\.|\[?::1)/i.test(url);
  copyText(url, onlyHere
    ? 'invite link copied, but it uses localhost so only this device can open it. open this page via the https://<your-ip>:port address instead.'
    : 'invite link copied: ' + url);
};
el.layoutBtn.onclick = () => {
  if(!S) return;
  S.layout = S.layout === 'grid' ? 'speaker' : 'grid';
  if(S.layout === 'grid'){ S.pinned = null; S.autoPin = null; }
  refreshLayout();
};
el.fullBtn.onclick = () => {
  if(document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if(el.meeting.requestFullscreen) el.meeting.requestFullscreen().catch(() => {});
};

EMOJIS.forEach(em => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = em;
  b.onclick = () => {
    if(!S || !socket) return;
    socket.emit('reaction', { emoji: em });
    floatEmoji(em, 'you');
    el.reactBar.classList.remove('show');
  };
  el.reactBar.appendChild(b);
});
el.reactBtn.onclick = e => { e.stopPropagation(); el.reactBar.classList.toggle('show'); };
document.addEventListener('click', e => {
  if(!e.target.closest('#cfReactBar')) el.reactBar.classList.remove('show');
});

el.grid.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if(!b || !S) return;
  const card = b.closest('.cf-tile');
  if(b.dataset.act === 'pin') togglePin(card.dataset.key);
  if(b.dataset.act === 'full'){
    if(document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if(card.requestFullscreen) card.requestFullscreen().catch(() => {});
  }
});
el.grid.addEventListener('dblclick', e => {
  const card = e.target.closest('.cf-tile');
  if(card && S && !e.target.closest('button')) togglePin(card.dataset.key);
});

document.addEventListener('keydown', e => {
  if(!S || !S.active) return;
  if(e.ctrlKey || e.metaKey || e.altKey) return;
  if(e.target.closest && e.target.closest('input, textarea, select')) return;
  if($('conference').classList.contains('pane-off')) return;
  const k = e.key.toLowerCase();
  if(k === 'm') toggleMic();
  else if(k === 'v') toggleCam();
  else if(k === 'h') toggleHand();
  else if(k === 'c') toggleSide('chat');
  else if(k === 'p') toggleSide('people');
  else if(k === 'e') toggleSide('fx');
});

if(MEDIA_ONLY) el.shareBtn.title = 'Share photo / video';
if(!el.meeting.requestFullscreen) el.fullBtn.style.display = 'none';  

try{ el.name.value = localStorage.getItem('blush-name') || ''; }catch(e){}
try{
  const q = new URLSearchParams(location.search).get('room');
  if(q){
    el.token.value = cleanRoom(q);
    setStatus(el.lobbyStatus, 'you were invited to room "' + cleanRoom(q) + '" — type your name and press Join Room.', 'on');
  }
}catch(e){}

if(window.ResizeObserver) new ResizeObserver(() => layoutGrid()).observe(el.grid);
window.addEventListener('resize', layoutGrid);
window.addEventListener('orientationchange', () => { layoutGrid(); setTimeout(layoutGrid, 250); setTimeout(layoutGrid, 600); });
document.addEventListener('fullscreenchange', () => setTimeout(layoutGrid, 100));

resetLobbyUI();
setInterval(monitorTick, 150);

})();