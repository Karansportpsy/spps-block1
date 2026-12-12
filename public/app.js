"use strict";
/* ================= Storage (same key as v1: existing records load unchanged) ================= */
const KEY="spps_block1_v1";
const LOGO="logo.webp";
const APP_VERSION="1.25.5"; const LEGAL_VERSION="2026-12-11.1";
const SCHEMA=4;  /* 4 = interventions are tagged on sessions from a list the practitioner keeps (ivs, session.ivIds);  3 = appointments are their own records (a session keeps the agreed next step and links to one);  1 = records before 1.18 (ids and dates only); 2 = created/updated stamps on every record, measure id (mid) on every score */
/* Interventions: a short starter list of general techniques (fixed ids, so every device starts with the same ones). The practitioner renames, archives, deletes and adds their own. */
const IV_START=[["iv-breathing","Breathing and relaxation"],["iv-pmr","Progressive muscle relaxation"],["iv-imagery","Imagery and visualisation"],["iv-selftalk","Self-talk"],["iv-goals","Goal setting"],["iv-routine","Pre-performance routine"],["iv-mindful","Mindfulness and attention training"],["iv-arousal","Arousal regulation"],["iv-cbt","Cognitive restructuring"],["iv-exposure","Graded exposure or return to sport"],["iv-refocus","Refocusing cues"],["iv-confidence","Confidence building"],["iv-psychoed","Psychoeducation"],["iv-motiv","Motivational interviewing"],["iv-bio","Biofeedback or HRV"],["iv-coach","Coach or team consultation"]];
const ivStart=()=>IV_START.map(([id,name])=>({id,name,on:true}));
const blank=()=>({schema:SCHEMA,ivs:ivStart(),athletes:[],sessions:[],assessments:[],shares:[],disclosures:[],notifs:{},log:[],drafts:{},comps:[],tools:[],results:[],appts:[],settings:{practitioner:"",staleDays:21,sessionLen:60,checkDays:3,moodLow:2,changePct:10,passHash:"",passSalt:"",autoLock:15,theme:"dark",lastAthlete:"",lastBackup:""}});
/* Earlier builds stored item-level questionnaire answers; keep the scores as results and drop the item answers */
const migrateForms=d=>{if(d&&Array.isArray(d.forms)&&d.forms.length){d.results=d.results||[];d.forms.forEach(fm=>{const rows=(d.assessments||[]).filter(x=>x.formId===fm.id);if(!rows.length)return;
  d.results.push({id:fm.id,athleteId:fm.athleteId,toolId:"",tool:rows[0].instrument.split(" · ")[0],date:fm.date,compId:fm.compId||"",note:"",values:rows.map(r=>({name:(r.instrument.split(" · ")[1]||r.instrument).replace(/\s*\(.*\)$/,""),level:"sub",type:"raw",dir:r.dir,value:r.score}))});
  rows.forEach(r=>{r.resultId=fm.id;r.stype="raw";delete r.formId})})}if(d)delete d.forms;return d};
/* ---- stable ids, timestamps and schema version
   Every athlete, session, score, result, competition, tool, summary and disclosure has an id that never changes and
   created/updated stamps. Every score also carries a measure id (mid): the same measure keeps the same mid across
   athletes and sessions, so later features can link data without matching on names. A record saved by a newer
   version of SPPS is refused, never opened and rewritten by an older one. */
const COLLS=["athletes","sessions","assessments","results","comps","tools","shares","disclosures","appts","ivs"];
const stampNow=()=>new Date().toISOString();
class NewerSchema extends Error{constructor(v){super("saved by a newer version (schema "+v+")");this.code="newer";this.schema=v}}
const NEWER_MSG="These records were saved by a newer version of SPPS. Reload this page (or reopen the app) to update, then try again.";
const approxStamp=r=>{const x=r.date||r.start||r.cdate||"";return /^\d{4}-\d{2}-\d{2}$/.test(x)?x+"T00:00:00.000Z":stampNow()};
function fillStamps(d){COLLS.forEach(c=>(Array.isArray(d[c])?d[c]:[]).forEach(r=>{if(!r||typeof r!=="object")return;if(!r.created)r.created=approxStamp(r);if(!r.updated)r.updated=r.created}))}
function fillMeasureIds(d){const by={};(Array.isArray(d.assessments)?d.assessments:[]).forEach(a=>{if(a&&a.mid&&a.instrument&&!by[a.instrument])by[a.instrument]=a.mid});
  (Array.isArray(d.assessments)?d.assessments:[]).forEach(a=>{if(!a||typeof a!=="object"||!a.instrument)return;if(!a.mid)a.mid=by[a.instrument]||(by[a.instrument]="m"+uid())})}
/* Appointments are their own records. A session keeps the agreed next step and links to one appointment (apptId).
   A session that still carries a follow-up date and has no link (records from before schema 3, or a device on an older version) is adopted here, outcomes and date history included. */
function fillAppts(d){if(!Array.isArray(d.appts))d.appts=[];
  (Array.isArray(d.sessions)?d.sessions:[]).forEach(s=>{if(!s||typeof s!=="object")return;
    if(s.apptId&&!d.appts.some(q=>q&&q.id===s.apptId))s.apptId="";
    if(s.due&&!s.apptId&&/^\d{4}-\d{2}-\d{2}$/.test(String(s.due))){
      const lg=(Array.isArray(s.fuLog)?s.fuLog:[]).filter(e=>e&&typeof e==="object"),st=s.fuEnd==="noshow"||s.fuEnd==="cancelled"?s.fuEnd:s.done?"held":"booked",last=lg[lg.length-1];
      const q={id:"p"+uid(),athleteId:s.athleteId,sessionId:s.id,date:String(s.due),apTime:/^\d{2}:\d{2}$/.test(String(s.dueTime||""))?String(s.dueTime):"",len:null,what:"followup",st,by:st==="noshow"||st==="cancelled"?"athlete":"",note:"",log:lg};
      if(st!=="booked")q.closedOn=last&&last.ts?last.ts:(s.doneDate&&/^\d{4}-\d{2}-\d{2}$/.test(String(s.doneDate))?s.doneDate+"T00:00:00.000Z":stampNow());
      d.appts.push(q);s.apptId=q.id}
    delete s.due;delete s.dueTime;delete s.fuLog;delete s.fuEnd})}
function fillIvs(d){if(!Array.isArray(d.ivs))d.ivs=ivStart();(Array.isArray(d.sessions)?d.sessions:[]).forEach(x=>{if(x&&typeof x==="object"&&!Array.isArray(x.ivIds))x.ivIds=[]})}
const MIGRATIONS={1:d=>{fillStamps(d);fillMeasureIds(d)},2:d=>{fillAppts(d)},3:d=>{fillIvs(d)}};   /* MIGRATIONS[n] upgrades schema n to n+1; add the next step here */
function migrate(d,ver){if(ver>SCHEMA)throw new NewerSchema(ver);for(let v=ver;v<SCHEMA;v++)(MIGRATIONS[v]||(()=>{}))(d);d.schema=SCHEMA;fillAppts(d);fillIvs(d);fillStamps(d);fillMeasureIds(d);fillUidc(d);return d}
const SNAP=new WeakMap(),snapOf=r=>JSON.stringify(r,(k,v)=>(k==="created"||k==="updated")?undefined:v);
function seedSnap(d){COLLS.forEach(c=>(d[c]||[]).forEach(r=>{if(r&&typeof r==="object")SNAP.set(r,snapOf(r))}))}
/* called on every save: new records get created/updated, changed records get a new updated, and every score keeps a measure id */
function touch(d){fillMeasureIds(d);fillAppts(d);fillIvs(d);fillUidc(d);const now=stampNow();COLLS.forEach(c=>(d[c]||[]).forEach(r=>{if(!r||typeof r!=="object")return;
  if(!r.created){r.created=r.updated=now;SNAP.set(r,snapOf(r));return}
  const t=snapOf(r);if(SNAP.has(r)&&SNAP.get(r)!==t)r.updated=now;SNAP.set(r,t)}))}
const measureId=inst=>{const m=db.assessments.find(a=>a.instrument===inst&&a.mid);return m?m.mid:"m"+uid()};
const hydrate=d=>{if(!d)return blank();const ver=Number(d.schema)||1;
  const x=Object.assign(blank(),migrateForms(d),{settings:Object.assign(blank().settings,d.settings||{}),drafts:d.drafts||{},comps:d.comps||[],tools:d.tools||[],results:d.results||[],appts:d.appts||[]});
  migrate(x,ver);clean(x);seedSnap(x);return x};
/* Every record that is loaded (device cache, account, backup file) passes through here, so a damaged or hand-made file
   cannot put markup or script into the page through fields that are shown without escaping (ids, numbers, dates, codes). */
const NOTE_TAGS=[["homework","Homework"],["practice","Practice"],["think","Think about"],["bring","Bring next time"],["question","Question to answer"]];
const ID_RE=/^[A-Za-z0-9_-]{1,64}$/,DATE_RE=/^\d{4}-\d{2}-\d{2}$/,TIME_RE=/^\d{2}:\d{2}$/;
const K_ID=new Set(["id","athleteId","compId","toolId","formId","mid","sessionId","apptId"]),K_NUM=new Set(["score","importance","mood","rating","readiness","value","staleDays","moodLow","changePct","autoLock","min","max","step","edits","len","sessionLen","checkDays"]),
 K_DATE=new Set(["date","due","end","start","doneDate","lastBackup","readOn","dob","ageOn","until"]),K_ENUM={priority:["A","B","C"],dir:["higher","lower","none"],reasonType:["other","self","others","child","law"],informed:["not_yet","before","after","no"],nst:["read","done","snooze"]},EMAIL_RE=/^[^\s@]+@[^\s@]+\.[^\s@]+$/,PHONE_RE=/^[0-9+()\-\s.]{6,20}$/,TS_RE=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}[0-9T:.+Z-]*$/;
function clean(d){const map={},fixId=v=>{if(v==null||v==="")return v===null?null:"";v=String(v);if(ID_RE.test(v))return v;return map[v]||(map[v]=uid())};
  const walk=o=>{if(Array.isArray(o)){o.forEach(x=>{if(x&&typeof x==="object")walk(x)});return}
   if(!o||typeof o!=="object")return;for(const k of Object.keys(o)){const v=o[k];
    if(k==="fields")continue;
    if(K_ID.has(k))o[k]=fixId(v);
    else if(K_NUM.has(k)&&typeof v!=="boolean"){if(v===null||v===""||v===undefined)o[k]=v===""?"":null;else{const n=Number(v);o[k]=Number.isFinite(n)?n:null}}
    else if(K_DATE.has(k)){if(v!=null&&typeof v!=="object")o[k]=DATE_RE.test(String(v))?String(v):""}
    else if(k==="dueTime"||k==="apTime")o[k]=TIME_RE.test(String(v||""))?String(v):"";
    else if(k==="age"){const n=typeof v==="number"?v:(typeof v==="string"&&/^\d{1,3}$/.test(v)?+v:NaN);o[k]=Number.isInteger(n)&&n>=3&&n<=100?n:null}
    else if(k==="phone")o[k]=typeof v==="string"&&PHONE_RE.test(v.trim())&&(v.match(/\d/g)||[]).length>=6?v.trim():"";
    else if(k==="email")o[k]=typeof v==="string"&&v.length<=120&&EMAIL_RE.test(v.trim())?v.trim():"";
    else if(k==="organisation"||k==="experience"||k==="address")o[k]=typeof v==="string"?v.slice(0,k==="address"?300:k==="experience"?200:120):"";
    else if(k==="editedOn"||k==="ts"||k==="created"||k==="updated"||k==="closedOn"){if(v!=null&&typeof v!=="object")o[k]=TS_RE.test(String(v))?String(v):""}
    else if(Object.prototype.hasOwnProperty.call(K_ENUM,k)){if(v!=null&&!K_ENUM[k].includes(v))o[k]=K_ENUM[k][k==="priority"?1:0]}
    else if(k==="type"&&typeof v==="string"&&typeof STYPES==="object"&&!STYPES[v])o[k]="raw";
    else if(k==="goals"&&typeof v==="string")o[k]=v?[v]:[];
    else if(k==="kind"&&v!=="profile")delete o[k];
    else if(k==="tags")o[k]=Array.isArray(v)?[...new Set(v.filter(x=>NOTE_TAGS.some(t=>t[0]===x)))]:[];
    else if(k==="goalsDone")o[k]=Array.isArray(v)?[...new Set(v.filter(x=>typeof x==="string").map(x=>x.slice(0,300)))].slice(0,50):[];
    else if(k==="athleteNote"&&typeof v!=="string")o[k]="";
    else if(v&&typeof v==="object")walk(v)}};
  ["athletes","sessions","assessments","shares","comps","tools","results"].forEach(c=>{if(!Array.isArray(d[c]))d[c]=[];d[c]=d[c].filter(x=>x&&typeof x==="object")});
  d.sessions.forEach(x=>{delete x.fuLog;delete x.fuEnd});
  {const seen=new Set();d.ivs=(Array.isArray(d.ivs)?d.ivs:[]).filter(x=>x&&typeof x==="object"&&typeof x.id==="string"&&ID_RE.test(x.id)&&typeof x.name==="string"&&x.name.trim()&&!seen.has(x.id)&&seen.add(x.id)).map(x=>({...x,name:x.name.trim().slice(0,60),on:x.on!==false}));
   d.sessions.forEach(x=>{x.ivIds=Array.isArray(x.ivIds)?[...new Set(x.ivIds.filter(i=>typeof i==="string"&&seen.has(i)))].slice(0,12):[]})}
  d.appts=(Array.isArray(d.appts)?d.appts:[]).filter(q=>q&&typeof q==="object"&&q.athleteId&&q.date).map(q=>{
    if(!["booked","held","noshow","cancelled"].includes(q.st))q.st="booked";
    if(!["athlete","me"].includes(q.by))q.by="";
    if(q.what!=="session"&&q.what!=="followup")q.what="followup";
    q.len=[30,45,60,90].includes(Number(q.len))?Number(q.len):null;
    q.note=typeof q.note==="string"?q.note.slice(0,500):"";
    q.log=(Array.isArray(q.log)?q.log:[]).filter(e=>e&&typeof e==="object"&&AP_RES.includes(e.res)).map(e=>{
      if(!AP_BY.includes(e.by))delete e.by;if(e.note!==undefined)e.note=typeof e.note==="string"?e.note.slice(0,500):"";
      if(e.to&&typeof e.to==="object"){e.to={due:DATE_RE.test(String(e.to.due||""))?String(e.to.due):"",dueTime:TIME_RE.test(String(e.to.dueTime||""))?String(e.to.dueTime):""};if(!e.to.due)delete e.to}else delete e.to;
      return e}).slice(-100);
    return q}).filter(q=>DATE_RE.test(String(q.date)));
  if(!Array.isArray(d.log))d.log=[];walk(d);
  d.settings.sessionLen=[30,45,60,90].includes(Number(d.settings.sessionLen))?Number(d.settings.sessionLen):60;d.settings.checkDays=[1,3,5,7].includes(Number(d.settings.checkDays))?Number(d.settings.checkDays):3;
  d.athletes.forEach(a=>{if(typeof a.name!=="string")a.name=String(a.name==null?"Unnamed":a.name);if(!a.consent||typeof a.consent!=="object")a.consent={recorded:false,coach:false,coachName:"",fields:{goals:true,concerns:false,readiness:true,support:true},date:"",note:""}});
  d.assessments=d.assessments.filter(x=>typeof x.score==="number");d.assessments.forEach(x=>{if(x.kind&&typeof x.importance!=="number")delete x.kind});
  const dr={};Object.keys(d.drafts||{}).forEach(k=>{if(d.drafts[k]&&typeof d.drafts[k]==="object"){walk(d.drafts[k]);dr[fixId(k)]=d.drafts[k]}});d.drafts=dr;
  if(d.settings.lastAthlete)d.settings.lastAthlete=fixId(d.settings.lastAthlete);if(!["dark","light","pink","system"].includes(d.settings.theme))d.settings.theme="dark";
  return d}
/* ================= Cloud: email sign-in + end-to-end encrypted sync =================
   Records are encrypted in the browser (AES-256-GCM, key from the practitioner's passcode) before they are
   cached on the device or uploaded. Supabase only ever stores the encrypted envelope. */
/* ---- Data-access layer: the ONLY code that talks to Supabase.
   The rest of the app calls DATA.auth / DATA.vault / DATA.legal / DATA.account and never imports a vendor library, so
   moving to another backend means rewriting this one block (the contract is written up in docs/backend-contract.md). */
const DATA=(()=>{
  if(!(window.supabase&&window.SPPS_CONFIG))return null;
  const c=window.supabase.createClient(SPPS_CONFIG.url,SPPS_CONFIG.key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,flowType:"implicit",storageKey:"spps_auth"}}),back=location.origin+"/";
  return {
   auth:{
    onChange:cb=>c.auth.onAuthStateChange(cb),
    session:()=>c.auth.getSession(),
    signUp:(email,password,meta,captchaToken)=>c.auth.signUp({email,password,options:{emailRedirectTo:back,data:meta,captchaToken:captchaToken||undefined}}),
    signIn:(email,password,captchaToken)=>c.auth.signInWithPassword({email,password,options:{captchaToken:captchaToken||undefined}}),
    signOut:()=>c.auth.signOut(),
    resendConfirmation:(email,captchaToken)=>c.auth.resend({type:"signup",email,options:{emailRedirectTo:back,captchaToken:captchaToken||undefined}}),
    sendReset:(email,captchaToken)=>c.auth.resetPasswordForEmail(email,{redirectTo:back,captchaToken:captchaToken||undefined}),
    setPassword:password=>c.auth.updateUser({password}),
    setMeta:data=>c.auth.updateUser({data})},
   vault:{
    fetch:async()=>{const {data,error}=await c.from("vaults").select("envelope,version,updated_at,updated_by_device").maybeSingle();if(error)throw error;return data},
    save:(envelope,expectedVersion,device)=>c.rpc("save_vault",{p_envelope:envelope,p_expected_version:expectedVersion,p_device:device}),
    history:()=>c.from("vault_history").select("id,version,saved_at").order("version",{ascending:false}).limit(20),
    version:id=>c.from("vault_history").select("envelope,version,saved_at").eq("id",id).maybeSingle(),
    wipe:async userId=>{const a=await c.from("vault_history").delete().eq("user_id",userId),b=await c.from("vaults").delete().eq("user_id",userId);return {error:a.error||b.error||null}}},
   legal:{record:row=>c.from("legal_acceptances").insert(row)},
   reminders:{
    publicKey:async()=>{const r=await c.rpc("get_push_public_key");if(r.error)throw r.error;return r.data},
    register:(endpoint,p256dh,auth)=>c.rpc("register_push_subscription",{p_endpoint:endpoint,p_p256dh:p256dh,p_auth:auth}),
    unregister:endpoint=>c.rpc("unregister_push_subscription",{p_endpoint:endpoint}),
    sync:(endpoint,items)=>c.rpc("sync_push_schedule",{p_endpoint:endpoint,p_items:items})},
   account:{remove:()=>c.rpc("delete_my_account")}}})();
let USER=null;                 /* {id,email} once signed in */
let REMOTE_V=0;                /* server version this device's copy is based on */
let CONFLICT=null;             /* {remote} when another device saved first */
let PENDING=null;              /* {cache,remote,offline} while waiting for the passcode */
let SYNC={state:"saved",at:null,err:""};
const cacheKey=()=>"spps_vault_"+(USER?USER.id:"none");
const readCache=()=>{try{return JSON.parse(localStorage.getItem(cacheKey()))}catch(e){return null}};
const writeCache=(env,dirty)=>{localStorage.setItem(cacheKey(),JSON.stringify({env,v:REMOTE_V,dirty:!!dirty,ts:Date.now()}))};
const readRaw=()=>{const c=readCache();return c?c.env:null};
const legacyRaw=()=>{try{return JSON.parse(localStorage.getItem(KEY))}catch(e){return null}};
let VAULT=null,vaultSalt="";
let db=blank();
let saveQ=Promise.resolve();
const sealEnv=async(s,k,salt)=>{const iv=crypto.getRandomValues(new Uint8Array(12));const ct=await crypto.subtle.encrypt({name:"AES-GCM",iv},k,enc(s));return {enc:1,v:3,alg:"AES-256-GCM; PBKDF2-SHA-256 600000",salt,iv:b64e(iv),ct:b64e(ct)}};
const save=()=>{if(!VAULT||!USER)return;/* locked: never touch the encrypted copy */
  touch(db);const s=JSON.stringify(db),k=VAULT,salt=vaultSalt;
  saveQ=saveQ.then(async()=>{const env=await sealEnv(s,k,salt);writeCache(env,true);schedulePush()}).catch(()=>toast("Could not save: browser storage is full or blocked."))};
const deviceLabel=()=>{const u=navigator.userAgent;return /android/i.test(u)?"Android phone":/iphone/i.test(u)?"iPhone":/ipad/i.test(u)?"iPad":/windows/i.test(u)?"Windows computer":/mac os/i.test(u)?"Mac":/linux/i.test(u)?"Linux computer":"Another device"};
let pushT=null,pushing=false;
function schedulePush(ms){clearTimeout(pushT);pushT=setTimeout(push,ms==null?1200:ms)}
function syncUI(){const el=$("syncp");if(el)el.outerHTML=syncPill()}
async function push(){
  if(!VAULT||!USER||CONFLICT||pushing)return;
  if(!navigator.onLine){SYNC={state:"offline"};syncUI();return}
  pushing=true;
  try{await saveQ;const c=readCache();if(!c||!c.dirty){pushing=false;return}
    SYNC={state:"saving"};syncUI();
    const {data,error}=await DATA.vault.save(c.env,REMOTE_V,deviceLabel());
    pushing=false;
    if(error){if(/version_conflict/.test(error.message||"")){await fetchConflict();return}
      SYNC={state:navigator.onLine?"error":"offline",err:error.message||""};syncUI();schedulePush(20000);return}
    REMOTE_V=Number(data);const c2=readCache();
    if(c2&&c2.env&&c2.env.ct===c.env.ct)writeCache(c.env,false);else{writeCache(c2.env,true);schedulePush(300)}
    SYNC={state:"saved",at:new Date()};syncUI();
    const lg=legacyRaw();if(lg&&S.importedLegacy){localStorage.removeItem(KEY);S.importedLegacy=false}
  }catch(err){pushing=false;SYNC={state:"offline"};syncUI();schedulePush(20000)}}
const fetchRemote=()=>DATA.vault.fetch();
async function fetchConflict(){try{const r=await fetchRemote();if(r&&r.version>REMOTE_V){CONFLICT={remote:r};SYNC={state:"conflict"};render();return}}catch(e){}SYNC={state:"error"};syncUI()}
async function pull(quiet){
  if(!VAULT||!USER||CONFLICT||!navigator.onLine)return;
  const c=readCache();if(c&&c.dirty){schedulePush(0);return}
  const a=document.activeElement;if(quiet&&a&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))return;
  let r;try{r=await fetchRemote()}catch(e){return}
  if(!r||r.version<=REMOTE_V)return;
  if(r.envelope.salt!==vaultSalt){toast("Your passcode was changed on another device. Unlock with the new passcode.");relock(r);return}
  try{const obj=await openEnv(r.envelope,VAULT);db=hydrate(obj);REMOTE_V=r.version;writeCache(r.envelope,false);SYNC={state:"saved",at:new Date()};render();toast("Updated with changes from your "+(r.updated_by_device||"other device")+".")}catch(e){if(e&&e.code==="newer")toast(NEWER_MSG)}}
function relock(remote){VAULT=null;db=blank();CONFLICT=null;PENDING={cache:null,remote,offline:false};localStorage.removeItem(cacheKey());S.vaultState="locked";render()}
async function loadVault(){
  S.vaultState="loading";render();recordAcceptance();
  const cache=readCache();let remote=null,offline=false;
  try{remote=await fetchRemote()}catch(e){offline=true}
  PENDING={cache,remote,offline};
  S.vaultState=(!remote&&!cache)?(offline?"offline-new":"none"):"locked";render()}
/* Sign-up confirmation: the link signs in on whichever device opens it. The device that
   created the account keeps its password in memory only (never stored) and checks, gently,
   so it can carry on without the person having to come back and sign in. */
let PEND_SIGNUP=null,signupT=null,signupBusy=false;
function dropSignup(){PEND_SIGNUP=null;clearTimeout(signupT)}
function signupWatch(){clearTimeout(signupT);
  if(!PEND_SIGNUP||S.authView!=="sent"||S.sentKind!=="signup"||S.auth==="in")return;
  if(PEND_SIGNUP.tries>=20)return;
  signupT=setTimeout(async()=>{if(!PEND_SIGNUP)return;PEND_SIGNUP.tries++;if(document.visibilityState==="visible")await A.continueSignup(false);signupWatch()},15000)}
function signedOutReset(){dropSignup();alClear();VAULT=null;USER=null;db=blank();REMOTE_V=0;CONFLICT=null;PENDING=null;clearTimeout(pushT);S={...S,view:"home",id:null,tb:null,re:null,cp:null,restore:null,pending:null,edit:null,vaultState:null,authView:"signin",recovery:false}}
async function boot(){
  if(!DATA){S.auth="noconfig";render();return}
  S.authView=showLanding()?"landing":(location.hash==="#signup"?"signup":"signin");
  S.auth="loading";render();
  DATA.auth.onChange((ev,session)=>{
    if(ev==="PASSWORD_RECOVERY"){S.recovery=true}
    const u=session&&session.user;
    if(u&&USER&&USER.id===u.id)USER.meta=u.user_metadata||{};
    if(u&&(!USER||USER.id!==u.id)){USER={id:u.id,email:u.email,meta:u.user_metadata||{}};try{localStorage.setItem("spps_returning","1")}catch(e){}S.auth="in";if(location.hash&&/access_token|type=/.test(location.hash))history.replaceState(null,"",location.pathname);setTimeout(loadVault,0)}
    else if(!u&&USER){signedOutReset();S.auth="out";render()}
    else if(!u&&S.auth!=="out"){S.auth="out";render()}
    else if(ev==="PASSWORD_RECOVERY"||ev==="USER_UPDATED")render()});
  const hashErr=new URLSearchParams(location.hash.slice(1)).get("error_description");
  if(hashErr){S.authMsg={err:true,t:hashErr.replace(/\+/g," ")};history.replaceState(null,"",location.pathname)}
  try{const {data}=await DATA.auth.session();if(!data.session&&S.auth==="loading"){S.auth="out";render()}}catch(e){S.auth="out";render()}}
const uid=()=>{const b=crypto.getRandomValues(new Uint8Array(8));return Array.from(b,x=>(x%36).toString(36)).join("")};
/* Local dates (v1 used toISOString, which gives yesterday's date before 05:30 in India) */
const iso=x=>`${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,"0")}-${String(x.getDate()).padStart(2,"0")}`;
const today=()=>iso(new Date());
const addDays=(d,n)=>{const x=new Date(d+"T00:00:00");x.setDate(x.getDate()+n);return iso(x)};
const days=(a,b)=>Math.round((new Date(b+"T00:00:00")-new Date(a+"T00:00:00"))/864e5);
const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt=d=>d?new Date(d+"T00:00:00").toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"}):"";
const tmS=t=>{if(!t)return"";const [h,m]=t.split(":");return new Date(2000,0,1,+h,+m).toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"})};
const fmtT=(d,t)=>fmt(d)+(t?" at "+tmS(t):""),fmtST=(d,t)=>fmtS(d)+(t?" at "+tmS(t):"");
const fmtS=d=>d?new Date(d+"T00:00:00").toLocaleDateString(undefined,{weekday:"short",day:"numeric",month:"short"}):"";
function log(action,athleteId){db.log.unshift({ts:new Date().toISOString(),action,athlete:athleteId?(ath(athleteId)||{}).name||"":""});db.log=db.log.slice(0,300);save()}
const ath=id=>db.athletes.find(a=>a.id===id);
/* UIDC: a code for each athlete, made once from the record's random id (never from the name), so every device arrives at the same code. Reports use it in place of the name unless the athlete has agreed to their name being used. */
const UIDC_AB="23456789ABCDEFGHJKMNPQRSTUVWXYZ",UIDC_RE=/^SPPS-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/;
function uidcHash(s){let h1=0xdeadbeef,h2=0x41c6ce57;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);h1=Math.imul(h1^c,2654435761);h2=Math.imul(h2^c,1597334677)}
  h1=Math.imul(h1^(h1>>>16),2246822507)^Math.imul(h2^(h2>>>13),3266489909);h2=Math.imul(h2^(h2>>>16),2246822507)^Math.imul(h1^(h1>>>13),3266489909);return 4294967296*(2097151&h2)+(h1>>>0)}
function uidcMake(id,n){let x=uidcHash("spps-uidc|"+id+"|"+n)%Math.pow(UIDC_AB.length,8),o="";for(let i=0;i<8;i++){o=UIDC_AB[x%UIDC_AB.length]+o;x=Math.floor(x/UIDC_AB.length)}return "SPPS-"+o.slice(0,4)+"-"+o.slice(4)}
function fillUidc(d){const list=(Array.isArray(d.athletes)?d.athletes:[]).filter(a=>a&&typeof a==="object"&&a.id).slice().sort((x,y)=>String(x.id).localeCompare(String(y.id))),seen=new Set();
  list.forEach(a=>{if(typeof a.uidc==="string"&&UIDC_RE.test(a.uidc)&&!seen.has(a.uidc)){seen.add(a.uidc)}else a.uidc=""});
  list.forEach(a=>{if(a.uidc)return;let n=0,c;do{c=uidcMake(a.id,n++)}while(seen.has(c));a.uidc=c;seen.add(c)})}
const nameOk=a=>!!(a&&a.consent&&a.consent.name===true);
/* what a report calls the athlete, and the same rule for any text typed into it */
const repName=a=>nameOk(a)?a.name:(a.uidc||"Athlete");
const nameParts=a=>[...new Set(String(a.name||"").split(/[\s,.;:()\-_/]+/).filter(w=>w.length>=2))].sort((x,y)=>y.length-x.length);
function repText(a,t){t=String(t==null?"":t);if(nameOk(a))return t;const w=nameParts(a);if(!w.length)return t;const full=String(a.name||"").trim();
  const re=new RegExp("(^|[^\\p{L}\\p{N}])("+[full,...w].filter(Boolean).map(x=>x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("|")+")(?![\\p{L}\\p{N}])","giu");return t.replace(re,(m,p)=>p+(a.uidc||"the athlete"))}
/* the file name a browser offers for Save as PDF comes from the page title, so that carries the same code */
function printAs(label){const was=document.title;document.title=label;const back=()=>{document.title=was;window.removeEventListener("afterprint",back)};window.addEventListener("afterprint",back);setTimeout(back,60000);window.print()}
const sess=id=>db.sessions.filter(s=>s.athleteId===id).sort((a,b)=>a.date.localeCompare(b.date));
const asmt=id=>db.assessments.filter(s=>s.athleteId===id).sort((a,b)=>a.date.localeCompare(b.date));
const $=id=>document.getElementById(id);
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
const enc=t=>new TextEncoder().encode(t);
const sha=async t=>hex(await crypto.subtle.digest("SHA-256",enc(t)));
const b64e=buf=>{const u=new Uint8Array(buf);let s="";for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)};
const b64d=s=>{const b=atob(s),u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u};
const rnd=n=>b64e(crypto.getRandomValues(new Uint8Array(n)));
const deriveKey=async(p,salt)=>{const k=await crypto.subtle.importKey("raw",enc(p),"PBKDF2",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"PBKDF2",salt:b64d(salt),iterations:600000,hash:"SHA-256"},k,{name:"AES-GCM",length:256},false,["encrypt","decrypt"])};
const openEnv=async(env,key)=>JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:b64d(env.iv)},key,b64d(env.ct))));
const locked=()=>!VAULT;
/* ================= State ================= */
let S={view:"home",id:null,tab:"overview",unlocked:false,edit:null,pending:null,cal:null,calDay:null,showAll:false,addOpen:false,tb:null,re:null,cp:null,restore:null,auth:"loading",authView:"signin",authMsg:null,recovery:false,vaultState:null,history:null};
let lastAct=Date.now();
/* ================= Icons ================= */
const I={
home:'<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
users:'<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c2 .7 3.2 2.4 3.6 5.2"/>',
shield:'<path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
gear:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
brain:'<path d="M12 5a3 3 0 0 0-5.6-1.5A3 3 0 0 0 4 8.5a3 3 0 0 0 .6 5.4A3.5 3.5 0 0 0 9 19a3 3 0 0 0 3-2z"/><path d="M12 5a3 3 0 0 1 5.6-1.5A3 3 0 0 1 20 8.5a3 3 0 0 1-.6 5.4A3.5 3.5 0 0 1 15 19a3 3 0 0 1-3-2z"/>',
lock:'<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/>',
search:'<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
arrow:'<path d="M5 12h14M13 6l6 6-6 6"/>',
check:'<path d="M5 12.5l4.5 4.5L19 7.5"/>',
cal:'<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
flag:'<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>',
moon:'<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
bell:'<path d="M6 9a6 6 0 0 1 12 0c0 6 2 7.5 2 8.5H4c0-1 2-2.5 2-8.5z"/><path d="M10 21a2 2 0 0 0 4 0"/>'};
const ic=(k,c="")=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${c}>${I[k]}</svg>`;
const AVC=["#29ABA7","#EB829C","#7cc0ea","#D3A32D","#5fc2a6","#f3b5c4","#e5c56a"];
const av=(n,lg)=>{let h=0;for(const ch of String(n))h=(h*31+ch.charCodeAt(0))>>>0;const w=String(n).trim().split(/\s+/).filter(Boolean);const ini=((w[0]||"?")[0]+(w.length>1?w[w.length-1][0]:"")).toUpperCase();return `<span class="av${lg?" lg":""}" style="background:${AVC[h%AVC.length]}" aria-hidden="true">${esc(ini)}</span>`};
/* ================= Logic ================= */
function lastSession(id){const s=sess(id);return s[s.length-1]}
/* ---- Appointments (private, inside the encrypted record only)
   An appointment is a date with an optional time. Status: booked, held (attended), noshow (did not attend), cancelled (by the athlete or by me).
   Its history (moves, outcomes, reopening) is kept on the appointment as log entries. A session links to its follow-up with apptId. */
const AP_BY=["athlete","me"],AP_RES=["held","moved","noshow","cancelled","reopened"];
const hmin=t=>{const m=/^(\d{2}):(\d{2})$/.exec(t||"");return m?(+m[1])*60+(+m[2]):null};
const apLenDef=()=>[30,45,60,90].includes(+db.settings.sessionLen)?+db.settings.sessionLen:60,apLen=q=>q.len||apLenDef();
const mhm=n=>String(Math.floor(n/60)).padStart(2,"0")+":"+String(n%60).padStart(2,"0");
const apStart=q=>q.apTime?hmin(q.apTime):null,apEnd=q=>q.apTime?hmin(q.apTime)+apLen(q):null;
/* intervention tags */
const ivName=id=>{const x=db.ivs.find(y=>y.id===id);return x?x.name:""};
const ivUsed=id=>db.sessions.filter(x=>(x.ivIds||[]).includes(id)).length;
const ivTags=s=>(s.ivIds||[]).map(ivName).filter(Boolean);
/* the picker shows the few you reach for most with this athlete (then most used overall, then your list order); the rest sit behind "More" */
function ivRank(aid){const mine=new Map(),all=new Map(),last=new Map();db.sessions.forEach(x=>(x.ivIds||[]).forEach(i=>{all.set(i,(all.get(i)||0)+1);if(x.athleteId===aid){mine.set(i,(mine.get(i)||0)+1);if(!last.has(i)||x.date>last.get(i))last.set(i,x.date)}}));
  const pos=new Map(db.ivs.map((x,k)=>[x.id,k]));
  return db.ivs.filter(x=>x.on).slice().sort((a,b)=>(mine.get(b.id)||0)-(mine.get(a.id)||0)||String(last.get(b.id)||"").localeCompare(String(last.get(a.id)||""))||(all.get(b.id)||0)-(all.get(a.id)||0)||pos.get(a.id)-pos.get(b.id))}
const IV_TOP=5;
function ivPicker(sel,pre,aid,pend){sel=sel||[];pend=(pend||[]).filter(n=>typeof n==="string"&&n.trim());const chip=x=>`<label><input type="checkbox" name="iv" value="${esc(x.id)}" ${sel.includes(x.id)?"checked":""}><span>${esc(x.name)}${x.on?"":" (archived)"}</span></label>`;
  const rk=ivRank(aid),top=rk.filter((x,i)=>i<IV_TOP||sel.includes(x.id)),rest=rk.filter(x=>!top.includes(x)),arch=db.ivs.filter(x=>!x.on&&sel.includes(x.id));
  return `<div class="chips" role="group" aria-label="Interventions used">${top.concat(arch).map(chip).join("")}</div>${rest.length?`<details class="ivd" style="margin-top:6px"><summary>More interventions (${rest.length})</summary><div class="chips" role="group" aria-label="More interventions">${rest.map(chip).join("")}</div></details>`:""}
   <label class="l" for="${pre}n" style="margin-top:8px">Another one <span class="mute small">(optional; it joins your list when you save)</span></label>
   <div class="ivpend" id="${pre}p" aria-live="polite">${pend.map(ivPend).join("")}</div>
   <div class="row" style="margin-top:6px"><input class="i" id="${pre}n" name="ivNew" form="ivnoform" maxlength="60" style="max-width:320px" autocomplete="off" enterkeyhint="done" data-onkeydown="A.ivKey(event,'${pre}')"><button type="button" class="b sm sec" data-onclick="A.ivAddTag('${pre}')">Add</button></div>`}
/* a new intervention waiting to be saved with the session: a tag with a remove button. The hidden field carries the name. */
const ivPend=n=>`<span class="ivp"><input type="hidden" name="ivAdd" value="${esc(n)}"><span>${esc(n)}</span><button type="button" class="ivx" data-onclick="A.ivDrop(this)" aria-label="Remove ${esc(n)}">×</button></span>`;
/* the form's data, plus any name typed in the box but not yet added (the box sits outside the form so Enter cannot submit it) */
function fdOf(form){const f=new FormData(form),t=form.querySelector("input[name=ivNew]");if(t&&t.value.trim())f.set("ivNew",t.value);return f}
/* reads the picker from a form; every new name is added to the list (or reused if it is already there), up to 12 tags */
function ivRead(f){const ids=f.getAll("iv").filter(i=>db.ivs.some(x=>x.id===i));
  f.getAll("ivAdd").concat([f.get("ivNew")||""]).forEach(raw=>{const nn=String(raw).trim().replace(/\s+/g," ").slice(0,60);if(!nn)return;
    let x=db.ivs.find(y=>y.name.toLowerCase()===nn.toLowerCase());if(x&&ids.includes(x.id))return;if(ids.length>=12)return;
    if(!x){x={id:"i"+uid(),name:nn,on:true};db.ivs.push(x)}else x.on=true;ids.push(x.id)});
  return [...new Set(ids)].slice(0,12)}
const apOf=s=>s&&s.apptId?db.appts.find(q=>q.id===s.apptId):null;
const stepAt=s=>{const q=apOf(s);return q&&q.st==="booked"?{due:q.date,dueTime:q.apTime||""}:{due:"",dueTime:""}};
const openSteps=id=>sess(id).filter(s=>s.nextStep&&!s.done);
const apSort=(x,y)=>(x.date+(x.apTime||"99")).localeCompare(y.date+(y.apTime||"99"));
const apNow=()=>{const n=new Date();return n.getHours()*60+n.getMinutes()};
const remTxt=()=>{try{const C=alCfg();return C.on&&C.lead>0?" A reminder comes "+C.lead+" minutes before.":C.on&&C.lead===0?" A reminder comes at the start time.":""}catch(e){return""}};
const apNextTxt=(aid,skip)=>{const n=apLive().filter(q=>q.athleteId===aid&&q.id!==skip&&q.date>=today()).sort(apSort)[0];return n?" Next: "+fmtST(n.date,n.apTime)+".":" Nothing else is booked yet. Add the next one from the Appointments tab when a date is agreed."};
const apWaiting=q=>q.st==="booked"&&(q.date<today()||(q.date===today()&&!!q.apTime&&apEnd(q)<=apNow()));
const apLive=()=>db.appts.filter(q=>q.st==="booked"&&ath(q.athleteId));
const apAth=id=>db.appts.filter(q=>q.athleteId===id).sort(apSort);
function apAdd(o){const q={id:"p"+uid(),athleteId:o.athleteId,sessionId:o.sessionId||"",date:o.date,apTime:o.apTime||"",len:o.len&&o.len!==apLenDef()?o.len:null,what:o.what||"followup",st:"booked",by:"",note:o.note||"",log:[]};db.appts.push(q);return q}
const apLog=(q,ev)=>{q.log.push({ts:stampNow(),due:q.date,dueTime:q.apTime||"",...ev});if(q.log.length>100)q.log=q.log.slice(-100)};
const AP_LABEL={held:"Attended",moved:"Moved",noshow:"Did not attend",cancelled:"Cancelled",reopened:"Reopened"};
const apLine=e=>fmtTs(e.ts)+" · "+(AP_LABEL[e.res]||e.res)+" · was "+fmtT(e.due,e.dueTime)+(e.res==="moved"&&e.to&&e.to.due?" → "+fmtT(e.to.due,e.to.dueTime):"")+(e.by==="athlete"?" · athlete asked":e.by==="me"?" · I changed it":"")+(e.note?" · "+e.note:"");
/* Clash check: two athletes cannot hold the same slot. Only timed appointments clash; a day with no time never warns. Always a warning, never a block. */
function apClash(q){const out={hard:[],same:[],comp:[]};if(!q.apTime)return out;
  const st=hmin(q.apTime),l=q.len||apLenDef(),day=apLive().filter(x=>x.id!==q.ignore&&x.date===q.date);
  out.hard=day.filter(x=>x.apTime&&st<apEnd(x)&&apStart(x)<st+l);
  out.same=day.filter(x=>x.athleteId===q.athleteId&&!out.hard.includes(x));
  out.comp=db.comps.filter(c=>c.athleteId===q.athleteId&&c.date<=q.date&&cEnd(c)>=q.date);return out}
function apFree(q,n){const l=q.len||apLenDef(),day=apLive().filter(x=>x.id!==q.ignore&&x.date===q.date&&x.apTime),from=hmin(q.apTime)||480,tn=q.date===today()?apNow():-1,r=[],free=t=>t>tn&&!day.some(x=>t<apEnd(x)&&apStart(x)<t+l);
  for(let t=Math.max(480,Math.ceil(from/15)*15);t+l<=1200&&r.length<n;t+=15)if(free(t))r.push(t);
  if(!r.length)for(let t=1200-l;t>=480&&r.length<n;t-=15)if(free(t))r.push(t);
  return r.sort((a,b)=>a-b)}
/* athletes whose latest appointment was missed or cancelled and who have nothing booked after it */
function needsRebook(){const out=[],t=today();db.athletes.forEach(a=>{const m=apAth(a.id);if(!m.length||m.some(q=>q.st==="booked"))return;
  const last=m[m.length-1];if(last.st==="noshow"||last.st==="cancelled")out.push({a,last,days:days(last.date,t)})});return out.sort((x,y)=>y.days-x.days)}
/* coach summary items and the athlete's rule for each: share every time, ask each time, never */
const SHARE_ITEMS=[["goals","Goals"],["readiness","Readiness to train or compete"],["support","How the coach can support them"],["concerns","A specific concern they choose"],["scores","Score changes since their start"],["mood","Mood they reported in sessions"]];
const SHARE_DEFAULT={goals:"yes",readiness:"yes",support:"yes",concerns:"no",scores:"no",mood:"no"};
const rule=(c,k)=>{const v=c&&c.fields&&c.fields[k];return v===true||v==="yes"?"yes":v==="ask"?"ask":"no"};
const RULE_TXT={yes:"share",ask:"ask each time",no:"never"};
const itemName=k=>(SHARE_ITEMS.find(x=>x[0]===k)||[k,k])[1];
const VERD_COACH={improved:"better than at the start",worse:"below where it started",steady:"about the same as at the start",changed:"changed since the start"};
function scoreLines(a){return Object.entries(seriesBy(a.id)).map(([n,l])=>{const c=change(l);return c?{m:n,v:c.verdict,from:c.base.date,to:c.last.date}:null}).filter(Boolean)}
function moodLine(a){const m=sess(a.id).filter(x=>typeof x.mood==="number").sort((x,y)=>x.date.localeCompare(y.date));if(!m.length)return null;
  const last=m.slice(-3),prev=m.slice(-6,-3),av=l=>Math.round(l.reduce((t,x)=>t+x.mood,0)/l.length*10)/10;const r={avg:av(last),n:last.length,trend:""};
  if(prev.length){const d=r.avg-av(prev);r.trend=d>=0.5?"higher than the sessions before":d<=-0.5?"lower than the sessions before":"about the same as the sessions before"}return r}
function seriesBy(id){const out={};asmt(id).forEach(a=>{(out[a.instrument]=out[a.instrument]||[]).push(a)});return out}
function change(list){
  if(list.length<2)return null;
  const base=list.find(x=>x.baseline)||list[0];const last=list[list.length-1];
  if(base===last)return null;
  const diff=last.score-base.score;const pct=base.score!==0?diff/Math.abs(base.score)*100:0;
  const good=last.dir==="lower"?-diff:diff;const st=STYPES[last.stype]||null;
  const small=st&&st.step!=null?Math.abs(diff)<st.step:Math.abs(pct)<db.settings.changePct;
  const verdict=small?"steady":last.dir==="none"?"changed":(good>0?"improved":"worse");
  return {base,last,diff,pct,verdict,n:list.length};
}
/* ================= Insight: pure functions over a record, for improvement tracking =================
   They take the record and return plain data. Nothing here touches the page, the network or storage, so the same
   functions can run on this device today and feed richer features later. Scores are linked by measure id (mid). */
const INSIGHT=(()=>{
  const dn=x=>Date.parse(x+"T00:00:00Z")/864e5,r2=n=>Math.round(n*100)/100,good=(dir,diff)=>dir==="lower"?-diff:dir==="none"?0:diff;
  const opts=o=>Object.assign({changePct:10,step:null,minPoints:3},o||{});
  /* every measure recorded for an athlete, oldest score first */
  function series(d,athleteId){const out={};
    (d.assessments||[]).filter(a=>a.athleteId===athleteId&&a.mid).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.created||"").localeCompare(String(b.created||""))).forEach(a=>{
      const m=out[a.mid]||(out[a.mid]={mid:a.mid,name:a.instrument,dir:a.dir||"higher",stype:a.stype||"",kind:a.kind||"",points:[]});
      m.name=a.instrument;m.points.push({id:a.id,date:a.date,score:a.score,baseline:!!a.baseline})});
    return Object.values(out)}
  /* least-squares line through the scores: change per 30 days */
  function per30(pts){const n=pts.length,xs=pts.map(p=>dn(p.date)),m=xs.reduce((t,x)=>t+x,0)/n,ys=pts.map(p=>p.score),my=ys.reduce((t,y)=>t+y,0)/n;
    const sxx=xs.reduce((t,x)=>t+(x-m)*(x-m),0);if(!sxx)return null;return r2(xs.reduce((t,x,i)=>t+(x-m)*(ys[i]-my),0)/sxx*30)}
  /* where one measure stands against its baseline and which way it is moving */
  function trend(m,o){o=opts(o);const p=m.points,n=p.length,base={mid:m.mid,name:m.name,dir:m.dir,n};
    if(n<2)return {...base,state:"insufficient"};
    const first=p.find(x=>x.baseline)||p[0],last=p[n-1],diff=last.score-first.score,pct=first.score?diff/Math.abs(first.score)*100:0;
    const span=Math.max(0,dn(last.date)-dn(first.date)),thr=Math.max(o.step||0,Math.abs(first.score)*o.changePct/100);
    const steady=Math.abs(diff)<(o.step!=null&&o.step>0?o.step:Math.abs(first.score)*o.changePct/100);
    const verdict=steady?"steady":m.dir==="none"?"changed":good(m.dir,diff)>0?"improved":"worse";
    const sl=n>=o.minPoints?per30(p):null;
    const fitted=sl==null?null:sl*span/30,direction=sl==null?"provisional":Math.abs(fitted)<thr?"flat":good(m.dir,fitted)>0?"improving":"worsening";
    return {...base,state:"ok",first,last,diff:r2(diff),pct:r2(pct),verdict,recent:r2(last.score-p[n-2].score),per30:sl,spanDays:span,direction}}
  /* mean of one measure inside two date windows, e.g. before and after an intervention block */
  function compareWindows(d,athleteId,mid,a,b){const m=series(d,athleteId).find(x=>x.mid===mid);if(!m)return null;
    const mean=w=>{const v=m.points.filter(p=>p.date>=w.from&&p.date<=w.to).map(p=>p.score);return v.length?r2(v.reduce((t,x)=>t+x,0)/v.length):null};
    const A=mean(a),B=mean(b);return {mid,name:m.name,a:A,b:B,diff:A==null||B==null?null:r2(B-A),better:A==null||B==null?null:good(m.dir,B-A)>0}}
  /* each measure's last score before a competition and first score after it */
  function aroundCompetition(d,athleteId,compId){const c=(d.comps||[]).find(x=>x.id===compId&&x.athleteId===athleteId);if(!c)return [];const end=c.end||c.date;
    return series(d,athleteId).map(m=>{const before=[...m.points].reverse().find(p=>p.date<=c.date),after=m.points.find(p=>p.date>end);
      return {mid:m.mid,name:m.name,before:before||null,after:after||null,diff:before&&after?r2(after.score-before.score):null,better:before&&after?good(m.dir,after.score-before.score)>0:null}})}
  /* the last few mood ratings against the few before them */
  function mood(d,athleteId,n){n=n||3;const v=(d.sessions||[]).filter(s=>s.athleteId===athleteId&&typeof s.mood==="number").sort((a,b)=>String(a.date).localeCompare(String(b.date))).map(s=>s.mood);
    if(!v.length)return null;const avg=l=>l.length?r2(l.reduce((t,x)=>t+x,0)/l.length):null,last=v.slice(-n),prev=v.slice(-2*n,-n);
    return {n:v.length,recent:avg(last),before:avg(prev),delta:prev.length?r2(avg(last)-avg(prev)):null}}
  /* how often sessions happen */
  function cadence(d,athleteId,today){const ds=(d.sessions||[]).filter(s=>s.athleteId===athleteId&&s.date).map(s=>s.date).sort();if(!ds.length)return {sessions:0,lastDate:null,daysSince:null,meanGap:null};
    const gaps=ds.slice(1).map((x,i)=>dn(x)-dn(ds[i]));return {sessions:ds.length,lastDate:ds[ds.length-1],daysSince:today?Math.round(dn(today)-dn(ds[ds.length-1])):null,meanGap:gaps.length?r2(gaps.reduce((t,x)=>t+x,0)/gaps.length):null}}
  /* Compliance = sessions attended / (sessions attended + follow-ups missed or cancelled by the athlete). Sessions attended are the sessions recorded for the athlete.
     Misses are only known from when outcomes were first recorded, so earlier misses are not in it.
     attendance at follow-ups, from the recorded outcomes only (nothing is assumed for follow-ups with no outcome recorded).
     Rate = held / (held + did not attend + cancelled by the athlete). Moves, and cancellations by the practitioner, do not count against the athlete. */
  function attendance(d,athleteId,today,recentDays){recentDays=recentDays||90;
    const ap=(d.appts||[]).filter(q=>q.athleteId===athleteId),sessions=(d.sessions||[]).filter(x=>x.athleteId===athleteId).length;
    const ev=ap.flatMap(q=>(q.log||[]).filter(e=>e&&e.res==="moved")),st=k=>ap.filter(q=>q.st===k).length;
    const held=st("held"),noshow=st("noshow"),cA=ap.filter(q=>q.st==="cancelled"&&q.by==="athlete").length,cM=ap.filter(q=>q.st==="cancelled"&&q.by!=="athlete").length;
    const resolved=held+noshow+cA,res=ap.filter(q=>q.st==="held"||q.st==="noshow"||(q.st==="cancelled"&&q.by==="athlete")).sort((a,b)=>(a.date+(a.apTime||"")).localeCompare(b.date+(b.apTime||"")));
    let streak=0;for(let i=res.length-1;i>=0&&res[i].st!=="held";i--)streak++;
    const cut=today?new Date(Date.parse(today+"T00:00:00Z")-recentDays*864e5).toISOString():"",closed=ap.filter(q=>q.st!=="booked").map(q=>String(q.closedOn||q.created||"").slice(0,10)).filter(Boolean).sort();
    const missed=noshow+cA,planned=sessions+missed;
    return {sessions,missed,planned,compliance:planned?r2(sessions/planned*100):null,held,noshow,cancelledByAthlete:cA,cancelledByMe:cM,moved:ev.length,movedByAthlete:ev.filter(e=>e.by==="athlete").length,movedByMe:ev.filter(e=>e.by!=="athlete").length,resolved,rate:resolved?r2(held/resolved*100):null,
      missStreak:streak,movedByAthleteRecent:cut?ev.filter(e=>e.by==="athlete"&&e.ts>=cut).length:0,since:closed.length?closed[0]:null,recent:res.slice(-10).map(q=>q.st==="held"?"held":q.st==="noshow"?"noshow":"cancelled")}}
  /* what was used, how often, and when (tags on sessions); athleteId null means everyone */
  function interventions(d,athleteId){const map=new Map(),nm=new Map((d.ivs||[]).map(x=>[x.id,x.name]));
    (d.sessions||[]).filter(x=>!athleteId||x.athleteId===athleteId).forEach(x=>(x.ivIds||[]).forEach(i=>{if(!nm.has(i))return;const m=map.get(i)||{id:i,name:nm.get(i),sessions:0,first:null,last:null};m.sessions++;if(!m.first||x.date<m.first)m.first=x.date;if(!m.last||x.date>m.last)m.last=x.date;map.set(i,m)}));
    return [...map.values()].sort((a,b)=>b.sessions-a.sessions||a.name.localeCompare(b.name))}
  /* one athlete in one object */
  function summary(d,athleteId,o,today){const t=series(d,athleteId).map(m=>trend(m,o)),ok=t.filter(x=>x.state==="ok");
    return {athleteId,measures:t,improved:ok.filter(x=>x.verdict==="improved").length,worse:ok.filter(x=>x.verdict==="worse").length,steady:ok.filter(x=>x.verdict==="steady").length,
      mood:mood(d,athleteId),cadence:cadence(d,athleteId,today)}}
  /* the same measure across athletes (possible because a measure keeps one mid everywhere) */
  function acrossAthletes(d,mid,o){return (d.athletes||[]).map(a=>{const m=series(d,a.id).find(x=>x.mid===mid);return m?{athleteId:a.id,athlete:a.name,...trend(m,o)}:null}).filter(Boolean)}
  return {series,trend,compareWindows,aroundCompetition,mood,cadence,attendance,interventions,summary,acrossAthletes,settings:()=>({changePct:db.settings.changePct})}})();
const stepTxt=x=>{const st=STYPES[x&&x.stype];return st&&st.step!=null?`Changes smaller than ${st.step} ${st.unit} are called steady.`:`Changes under ${db.settings.changePct}% are called steady.`};
const dirTxt=d=>d==="lower"?"lower is better":d==="none"?"no better direction on its own":"higher is better";
function attention(a){
  const r=[];const s=sess(a.id),ls=s[s.length-1],t=today();
  apAth(a.id).filter(apWaiting).forEach(q=>r.push({lvl:"warn",txt:"Appointment on "+fmt(q.date)+" is waiting for an outcome"}));
  {const nr=needsRebook().find(n=>n.a.id===a.id);if(nr)r.push({lvl:"warn",txt:"Nothing booked since the appointment on "+fmt(nr.last.date)+(nr.last.st==="noshow"?" that was not attended":" that was cancelled")+(nr.days>=(+db.settings.checkDays||3)?" ("+nr.days+" day"+(nr.days===1?"":"s")+" ago). Time to check in.":"")})}
  {const at=INSIGHT.attendance(db,a.id,t);
   if(at.missStreak>=2)r.push({lvl:"warn",txt:"Has not attended or has cancelled the last "+at.missStreak+" appointments. A good moment to check in."});
   if(at.movedByAthleteRecent>=3)r.push({lvl:"info",txt:"Asked to move "+at.movedByAthleteRecent+" appointments in the last 90 days"})}
  if(!ls)r.push({lvl:"warn",txt:"No session recorded yet"});
  else if(days(ls.date,t)>db.settings.staleDays)r.push({lvl:"warn",txt:"No session for "+days(ls.date,t)+" days"});
  const moods=s.filter(x=>x.mood);
  if(moods.length){const m=moods[moods.length-1].mood;if(m<=db.settings.moodLow)r.push({lvl:"bad",txt:"Latest mood rating is "+m+"/5"});
    if(moods.length>1&&moods[moods.length-2].mood-m>=2)r.push({lvl:"warn",txt:"Mood rating dropped from "+moods[moods.length-2].mood+" to "+m})}
  Object.entries(seriesBy(a.id)).forEach(([n,l])=>{const c=change(l);if(c&&c.verdict==="worse")r.push({lvl:"warn",txt:n+" is worse than baseline ("+c.base.score+" → "+c.last.score+")"})});
  comps(a.id).filter(c=>cLive(c,t)).forEach(c=>{const dd=Math.max(0,days(t,c.date));
    if(dd<=7&&!c.plan)r.push({lvl:c.priority==="A"?"bad":"warn",txt:c.name+" "+cStat(c)+": no pre-competition plan"});
    if(dd<=7&&c.plan&&c.plan.readiness&&c.plan.readiness<=2)r.push({lvl:"bad",txt:"Readiness "+c.plan.readiness+"/5 before "+c.name});
    if(dd<=14&&(!ls||days(ls.date,t)>14))r.push({lvl:"warn",txt:c.name+" "+cStat(c)+"; last session "+(ls?days(ls.date,t)+" days ago":"never")})});
  comps(a.id).filter(c=>cEnd(c)<t&&!c.review&&days(cEnd(c),t)<=30).forEach(c=>r.push({lvl:"info",txt:"Post-competition review pending: "+c.name}));
  if(!asmt(a.id).some(x=>x.baseline))r.push({lvl:"info",txt:"No baseline assessment saved"});
  if(!a.consent||!a.consent.recorded)r.push({lvl:"info",txt:"Sharing rules not recorded"});
  return r;
}
const score=r=>r.filter(q=>q.lvl==="bad").length*3+r.filter(q=>q.lvl==="warn").length;
function complete(a){const s=sess(a.id);const st=[["Record created",true],["Goals written",(a.goals||[]).length>0],["Sharing rules recorded",!!(a.consent&&a.consent.recorded)],["Baseline score saved",asmt(a.id).some(x=>x.baseline)],["First session recorded",s.length>0],["Next step agreed",s.some(x=>x.nextStep)]];return {st,pct:Math.round(st.filter(x=>x[1]).length/st.length*100)}}
/* ================= Competitions ================= */
const comps=id=>(db.comps||[]).filter(c=>c.athleteId===id).sort((a,b)=>a.date.localeCompare(b.date));
const cdLabel=d=>{const n=days(today(),d);return n===0?"today":n===1?"tomorrow":n>1?"in "+n+" days":(-n)+" day"+(n===-1?"":"s")+" ago"};
/* competitions run from a first day to an optional last day; a one-day event has no end */
const cEnd=c=>c.end&&c.end>c.date?c.end:c.date,cLive=(c,t)=>cEnd(c)>=t,cOn=(c,t)=>c.date<=t&&cEnd(c)>=t,cLen=c=>days(c.date,cEnd(c))+1;
const fmtR=c=>cLen(c)>1?fmtS(c.date)+" to "+fmtS(cEnd(c))+" · "+cLen(c)+" days":fmtS(c.date);
const cStat=c=>{const t=today();if(cOn(c,t)&&cLen(c)>1)return "in progress, day "+(days(c.date,t)+1)+" of "+cLen(c);if(c.date>=t||cLen(c)===1)return cdLabel(c.date);return "ended "+cdLabel(cEnd(c))};
/* ================= Questionnaire results (practitioner-defined layouts; no item content) ================= */
const STYPES={raw:{l:"Raw score",s:"raw",step:null},percentile:{l:"Percentile",s:"percentile",min:0,max:100,step:10,unit:"percentile points"},z:{l:"z-score",s:"z",min:-5,max:5,step:0.5,unit:"(half a standard deviation)"},t:{l:"T-score",s:"T",min:0,max:100,step:5,unit:"T points (half a standard deviation)"},sten:{l:"Sten",s:"sten",min:1,max:10,step:1,unit:"sten"}};
STYPES.z.unit="z (half a standard deviation)";
const STARTERS={
 csai2:["CSAI-2",[["Cognitive anxiety","sub","raw","lower"],["Somatic anxiety","sub","raw","none"],["Self-confidence","sub","raw","higher"]]],
 sms28:["SMS-28",[["Intrinsic motivation: to know","sub","raw","higher"],["Intrinsic motivation: to accomplish","sub","raw","higher"],["Intrinsic motivation: stimulation","sub","raw","higher"],["Identified regulation","sub","raw","higher"],["Introjected regulation","sub","raw","none"],["External regulation","sub","raw","none"],["Amotivation","sub","raw","lower"]]],
 sas2:["SAS-2",[["Total anxiety","primary","raw","lower"],["Somatic anxiety","sub","raw","lower"],["Worry","sub","raw","lower"],["Concentration disruption","sub","raw","lower"]]],
 acsi28:["ACSI-28",[["Personal coping resources (total)","primary","raw","higher"],["Coping with adversity","sub","raw","higher"],["Coachability","sub","raw","higher"],["Concentration","sub","raw","higher"],["Confidence and achievement motivation","sub","raw","higher"],["Goal setting and mental preparation","sub","raw","higher"],["Peaking under pressure","sub","raw","higher"],["Freedom from worry","sub","raw","higher"]]]};
const blankFactor=()=>({name:"",level:"sub",type:"raw",dir:"higher"});
const instName=(tool,name,type)=>`${tool} · ${name} (${STYPES[type].s})`;
/* normal curve helpers, for an approximate percentile beside z, T and sten scores */
const phi=z=>{const s=z<0?-1:1,x=Math.abs(z)/Math.SQRT2,t=1/(1+0.3275911*x),y=1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x);return 0.5*(1+s*y)};
const toZ=(type,v)=>type==="z"?v:type==="t"?(v-50)/10:type==="sten"?(v-5.5)/2:null;
const ord=n=>{const k=n%100;return n+((k>10&&k<14)?"th":({1:"st",2:"nd",3:"rd"}[n%10]||"th"))};
function scoreHint(type,v){if(v===""||v==null||isNaN(v))return"";const st=STYPES[type];if(st.min!=null&&(v<st.min||v>st.max))return `<span style="color:var(--bad)">Outside the usual ${st.l} range (${st.min} to ${st.max})</span>`;
  const z=toZ(type,+v);if(z==null)return type==="percentile"?`Scored higher than about ${Math.round(v)}% of the norm group`:"";const p=Math.min(99,Math.max(1,Math.round(phi(z)*100)));return `About the ${ord(p)} percentile if the norms are normally distributed`}
const ring=(pct,sz=48,col="var(--g)")=>{const r=sz/2-5,c=2*Math.PI*r;return `<span class="ring" style="width:${sz}px;height:${sz}px"><svg width="${sz}" height="${sz}" aria-hidden="true"><circle cx="${sz/2}" cy="${sz/2}" r="${r}" fill="none" stroke="var(--card2)" stroke-width="5"/><circle cx="${sz/2}" cy="${sz/2}" r="${r}" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${(c*pct/100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${sz/2} ${sz/2})"/></svg><span>${pct}%</span></span>`};
/* Plain-language check for coach-facing text */
const JARGON={"arousal":"energy level","cognitive":"thinking","somatic":"body tension","self-efficacy":"confidence","rumination":"going over things again and again","catastrophi":"expecting the worst","maladaptive":"unhelpful","intervention":"plan","psychometric":"questionnaire","cbt":"(name the skill, not the therapy)","visualisation":"mental rehearsal","imagery":"mental rehearsal","attentional":"focus","efficacy":"confidence"};
const SENSITIVE=["diagnos","disorder","depress","trauma","suicid","self-harm","self harm","eating","medication","panic attack","abuse","therapy"];
function jargonHits(t){t=(t||"").toLowerCase();const j=Object.keys(JARGON).filter(k=>new RegExp("\\b"+k).test(t));const s=SENSITIVE.filter(k=>t.includes(k));return {j,s,w:(t.match(/\S+/g)||[]).length}}
function jargonHTML(t,limit){const h=jargonHits(t);let o="";if(h.j.length)o+=`<span class="tag warn">Jargon: ${h.j.map(k=>esc(k)+" → "+esc(JARGON[k])).join("; ")}</span>`;if(h.s.length)o+=`<span class="tag bad">Sensitive: ${h.s.map(esc).join(", ")}. Is this within what the athlete agreed to share?</span>`;if(limit&&h.w>limit)o+=`<span class="tag warn">${h.w} words. Aim for ${limit} or fewer.</span>`;return o||(t?'<span class="tag ok">Plain language</span>':"")}
/* ================= Charts ================= */
const ws=d=>{const x=new Date(d+"T00:00:00");x.setDate(x.getDate()-((x.getDay()+6)%7));return iso(x)};
function smooth(p,lo,hi){if(p.length<2)return"";let d=`M${p[0][0].toFixed(1)} ${p[0][1].toFixed(1)}`;const cl=v=>Math.max(hi,Math.min(lo,v));for(let i=0;i<p.length-1;i++){const a=p[i-1]||p[i],b=p[i],c=p[i+1],e=p[i+2]||c;d+=` C${(b[0]+(c[0]-a[0])/6).toFixed(1)} ${cl(b[1]+(c[1]-a[1])/6).toFixed(1)},${(c[0]-(e[0]-b[0])/6).toFixed(1)} ${cl(c[1]-(e[1]-b[1])/6).toFixed(1)},${c[0].toFixed(1)} ${c[1].toFixed(1)}`}return d}
/* ================= Activity views: days, weeks, months, years =================
   One choice (kept on this device) drives both the Activity line and the sessions bars on Today. */
const PERS=[["day","Days"],["week","Weeks"],["month","Months"],["year","Years"]],PER_KEYS={a:"spps-activity-view",s:"spps-sessions-view"},PER_DEF={a:"week",s:"day"},GRAD=["#4fd0cb,#29ABA7","#f6a8bb,#EB829C","#e9c463,#D3A32D","#2fa58a,#177D69","#3f9bd0,#1673A3","#f6a8bb,#EB829C","#4fd0cb,#29ABA7"];
const perNow=tile=>{try{const v=localStorage.getItem(PER_KEYS[tile]);return PERS.some(p=>p[0]===v)?v:PER_DEF[tile]}catch(e){return PER_DEF[tile]}};
const ymd=(y,m,d)=>iso(new Date(y,m,d)),mShort=(y,m)=>new Date(y,m,1).toLocaleDateString(undefined,{month:"short"}),mLong=(y,m)=>new Date(y,m,1).toLocaleDateString(undefined,{month:"long",year:"numeric"}),dShort=d=>new Date(d+"T00:00:00").toLocaleDateString(undefined,{day:"numeric",month:"short"});
const perSeg=(per,tile)=>`<div class="pvseg" role="group" aria-label="Show ${tile==="a"?"activity":"sessions"} by">${PERS.map(([k,l])=>`<button type="button" class="${per===k?"on":""}" aria-pressed="${per===k}" data-onclick="A.per('${tile}','${k}')">${l}</button>`).join("")}</div>`;
const nS=n=>n+" session"+(n===1?"":"s");
/* Activity trend: sessions and next steps agreed, in the last 30 days, 12 weeks, 12 months or 5 years */
function actSeries(per){const t=today(),Y=+t.slice(0,4),M=+t.slice(5,7)-1,B=[];let range;
  if(per==="day"){range="Last 30 days";for(let i=29;i>=0;i--){const d=addDays(t,-i);B.push({lo:d,hi:addDays(d,1),l:dShort(d),t:fmt(d)})}}
  else if(per==="month"){range="Last 12 months";for(let i=11;i>=0;i--){const o=new Date(Y,M-i,1),y=o.getFullYear(),m=o.getMonth();B.push({lo:ymd(y,m,1),hi:ymd(y,m+1,1),l:mShort(y,m)+(m===0||i===11?" "+String(y).slice(2):""),t:mLong(y,m)})}}
  else if(per==="year"){range="Last 5 years";for(let i=4;i>=0;i--){const y=Y-i;B.push({lo:y+"-01-01",hi:(y+1)+"-01-01",l:""+y,t:""+y})}}
  else{range="Last 12 weeks";const w0=ws(t);for(let i=11;i>=0;i--){const lo=addDays(w0,-7*i);B.push({lo,hi:addDays(lo,7),l:dShort(lo),t:"Week of "+fmt(lo)})}}
  const cnt=f=>B.map(x=>db.sessions.filter(s=>s.date>=x.lo&&s.date<x.hi&&f(s)).length);
  return {per,B,range,a:cnt(()=>true),b:cnt(s=>!!s.nextStep)}}
function lineChart(AS){const {per,B,a,b}=AS,n=B.length,W=640,H=230,L=34,R=12,T=14,Bt=30,mx=Math.max(2,...a,...b),top=Math.ceil(mx/2)*2,stp=Math.ceil(n/6),
  x=i=>L+i*(W-L-R)/(n-1),y=v=>H-Bt-v/top*(H-T-Bt);
  let g="";for(let k=0;k<=4;k++){const v=top*k/4,yy=y(v);g+=`<line x1="${L}" x2="${W-R}" y1="${yy}" y2="${yy}" stroke="var(--line)"/><text x="${L-8}" y="${yy+4}" text-anchor="end">${Number.isInteger(v)?v:v.toFixed(1)}</text>`}
  B.forEach((q,i)=>{if((n-1-i)%stp===0)g+=`<text x="${x(i)}" y="${H-8}" text-anchor="middle">${esc(q.l)}</text>`});
  const pa=a.map((v,i)=>[x(i),y(v)]),pb=b.map((v,i)=>[x(i),y(v)]),unit={day:"day",week:"week",month:"month",year:"year"}[per];
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Sessions and next steps per ${unit}. ${esc(AS.range)}.">${g}<defs><linearGradient id="ar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#29ABA7" stop-opacity=".35"/><stop offset="1" stop-color="#29ABA7" stop-opacity="0"/></linearGradient></defs><path d="${smooth(pa,y(0),y(top))} L${x(n-1)} ${y(0)} L${x(0)} ${y(0)}Z" fill="url(#ar)"/><path d="${smooth(pb,y(0),y(top))}" fill="none" stroke="var(--gold)" stroke-width="2" stroke-dasharray="5 5"/><path d="${smooth(pa,y(0),y(top))}" fill="none" stroke="var(--pu)" stroke-width="3.5" stroke-linecap="round"/>${pa.map((p,i)=>`<circle cx="${p[0]}" cy="${p[1]}" r="${n>14?2.6:3.5}" fill="var(--pu)"><title>${esc(B[i].t)}: ${a[i]} sessions, ${b[i]} next steps</title></circle>`).join("")}</svg>`}
/* Sessions bars: the days of a week, the weeks of a month, the months of a year, or five years. po steps back one week, month, year or five years. */
function barSet(per,po){const t=today(),Y=+t.slice(0,4),M=+t.slice(5,7)-1,B=[];let title,cs;
  if(per==="day"){const w=addDays(ws(t),-7*po);cs=w;["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].forEach((l,i)=>{const d=addDays(w,i);B.push({lo:d,hi:addDays(d,1),l,t:fmt(d),now:d===t})});
    title=po===0?"Sessions this week":po===1?"Sessions last week":"Sessions in the week of "+fmt(w)}
  else if(per==="week"){const o=new Date(Y,M-po,1),y=o.getFullYear(),m=o.getMonth(),ms=ymd(y,m,1),me=ymd(y,m+1,1);cs=ms;
    for(let w=ws(ms);w<me;w=addDays(w,7)){const lo=w<ms?ms:w,e=addDays(w,7),hi=e>me?me:e;B.push({lo,hi,l:dShort(lo),t:"Week from "+fmt(lo),now:t>=lo&&t<hi})}
    title=po===0?"Sessions this month":po===1?"Sessions last month":"Sessions in "+mLong(y,m)}
  else if(per==="month"){const y=Y-po;cs=y+"-01-01";for(let m=0;m<12;m++)B.push({lo:ymd(y,m,1),hi:ymd(y,m+1,1),l:mShort(y,m),s:mShort(y,m).charAt(0).toUpperCase(),t:mLong(y,m),now:y===Y&&m===M});
    title=po===0?"Sessions this year":po===1?"Sessions last year":"Sessions in "+y}
  else{const end=Y-5*po;cs=(end-4)+"-01-01";for(let y=end-4;y<=end;y++)B.push({lo:y+"-01-01",hi:(y+1)+"-01-01",l:""+y,t:""+y,now:y===Y});title="Sessions by year"+(po?", "+(end-4)+" to "+end:"")}
  const n=B.map(x=>db.sessions.filter(s=>s.date>=x.lo&&s.date<x.hi).length),first=db.sessions.reduce((m,s)=>!m||s.date<m?s.date:m,"");
  return {B,n,title,total:n.reduce((s,v)=>s+v,0),prev:!!first&&first<cs,next:po>0}}
function barTile(per,po){const {B,n,title,total,prev,next}=barSet(per,po),mx=Math.max(3,...n),top=Math.max(...n);
  return `<div class="hd"><h2>${esc(title)}</h2><span style="flex:1"></span>${perSeg(per,"s")}</div>
  <div class="bars${B.length>7?" dn":""}" role="img" aria-label="${esc(title)}: ${B.map((x,i)=>esc(x.l)+" "+n[i]).join(", ")}">${B.map((x,i)=>`<div class="bar" data-n="${n[i]}" title="${esc(x.t)}: ${nS(n[i])}"><div class="tr">${n[i]?`<div class="fl" style="height:${n[i]/mx*100}%;background:linear-gradient(${GRAD[i%7]})"></div>`:""}${n[i]&&n[i]===top?`<span class="tip">${n[i]}</span>`:""}</div><span${x.now?' class="now"':""}>${x.s?`<span class="lb3">${esc(x.l)}</span><span class="lb1">${esc(x.s)}</span>`:esc(x.l)}</span></div>`).join("")}</div>
  <div class="pvnav"><button type="button" class="b sm sec" data-onclick="A.perGo(1)" ${prev?"":"disabled"}>‹ Earlier</button><button type="button" class="b sm sec" data-onclick="A.perGo(-1)" ${next?"":"disabled"}>Later ›</button><span class="small mute">${nS(total)} shown</span></div>`}
function spark(pts,opts={}){
  if(pts.length<1)return"";const W=340,H=110,p=24;const vs=pts.map(x=>x.v);let lo=opts.min!=null?opts.min:Math.min(...vs),hi=opts.max!=null?opts.max:Math.max(...vs);if(lo===hi){lo-=1;hi+=1}
  const x=i=>p+(pts.length===1?(W-2*p)/2:i*(W-2*p)/(pts.length-1)),y=v=>H-p-(v-lo)/(hi-lo)*(H-2*p);
  const path=pts.map((q,i)=>(i?"L":"M")+x(i).toFixed(1)+" "+y(q.v).toFixed(1)).join(" ");const bl=pts.find(q=>q.base);
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Trend chart">
  <line x1="${p}" y1="${H-p}" x2="${W-p}" y2="${H-p}" stroke="var(--line)"/>${bl?`<line x1="${p}" x2="${W-p}" y1="${y(bl.v)}" y2="${y(bl.v)}" stroke="var(--mute)" stroke-dasharray="3 4"/><text x="${W-p}" y="${y(bl.v)-5}" text-anchor="end">baseline</text>`:""}
  <path d="${path}" fill="none" stroke="var(--pu)" stroke-width="2.5"/>
  ${pts.map((q,i)=>`<circle cx="${x(i)}" cy="${y(q.v)}" r="${q.base?5.5:4}" fill="${q.base?"var(--card)":"var(--pu)"}" stroke="var(--pu)" stroke-width="2"><title>${esc(fmt(q.date))}: ${q.v}${q.base?" (baseline)":""}</title></circle><text x="${x(i)}" y="${y(q.v)-9}" text-anchor="middle" style="fill:var(--ink)">${q.v}</text>`).join("")}
  <text x="${p}" y="${H-6}">${esc(fmt(pts[0].date))}</text><text x="${W-p}" y="${H-6}" text-anchor="end">${esc(fmt(pts[pts.length-1].date))}</text></svg></div>`}
function donut(parts){const tot=parts.reduce((s,p)=>s+p[1],0)||1,r=52,c=2*Math.PI*r;let off=0;
  return `<svg viewBox="0 0 140 140" width="140" height="140" role="img" aria-label="Sharing status">${parts.map(([l,v,col])=>{const len=c*v/tot;const s=`<circle cx="70" cy="70" r="${r}" fill="none" stroke="${col}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${(c-len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 70 70)"><title>${esc(l)}: ${v}</title></circle>`;off+=len;return s}).join("")}<text x="70" y="66" text-anchor="middle" style="fill:var(--ink);font-size:22px;font-weight:600">${db.athletes.length}</text><text x="70" y="86" text-anchor="middle" style="fill:var(--mute);font-size:11px">athletes</text></svg>`}
/* ================= Toast + undo ================= */
let tTimer;const toastMs=(msg,undo,label)=>label==="Reload"?60000:Math.min(10000,Math.max(undo?6500:3200,String(msg).length*55));
function toast(msg,undo,label){const t=$("toast"),b=$("toastBtn");$("toastMsg").textContent=msg;b.hidden=!undo;b.textContent=label||"Undo";b.onclick=undo?()=>{undo();t.classList.remove("on")}:null;t.classList.add("on");clearTimeout(tTimer);tTimer=setTimeout(()=>t.classList.remove("on"),toastMs(msg,undo,label))}
function undoable(label,fn,msg){const prev=JSON.stringify(db);fn();save();render();toast(msg||label,()=>{const keep=db.log;db=JSON.parse(prev);db.log=keep;log("Undid: "+label);render();toast("Undone")})}
/* ================= Actions ================= */
let draftT;
const A={
 go(v,id,tab){S.po=0;S.view=v;if(id!==undefined)S.id=id;S.tab=tab||"overview";S.ath=false;S.aedit=null;S.disc=false;S.dd=null;S.edit=null;S.pending=null;S.addOpen=false;if(v==="athlete"&&S.id){db.settings.lastAthlete=S.id;save()}render();window.scrollTo(0,0)},
 tab(t){S.tab=t;S.ath=false;S.aedit=null;S.disc=false;S.dd=null;S.edit=null;S.pending=null;S.tb=null;S.re=null;render()},
 async unlock(e){e.preventDefault();const p=$("pw").value,b=$("unb");if(b){b.disabled=true;b.textContent="Unlocking…"}
  const {cache,remote}=PENDING||{};let env,base,dirty=false,conflict=null;
  if(remote&&cache&&cache.dirty){env=cache.env;base=cache.v;dirty=true;if(cache.v!==remote.version)conflict=remote}
  else if(remote){env=remote.envelope;base=remote.version}
  else if(cache){env=cache.env;base=cache.v;dirty=!!cache.dirty}
  try{const k=await deriveKey(p,env.salt);const obj=await openEnv(env,k);
    if(conflict&&conflict.envelope.salt!==env.salt){/* passcode changed elsewhere: the server copy wins */const k2=await deriveKey(p,conflict.envelope.salt).catch(()=>null);if(k2){try{const o2=await openEnv(conflict.envelope,k2);db=hydrate(o2);VAULT=k2;vaultSalt=conflict.envelope.salt;REMOTE_V=conflict.version;writeCache(conflict.envelope,false);finishUnlock();toast("Loaded the latest version saved on your "+(conflict.updated_by_device||"other device")+".");return}catch(x){}}}
    db=hydrate(obj);VAULT=k;vaultSalt=env.salt;REMOTE_V=base;
    if(remote&&!dirty)writeCache(remote.envelope,false);
    if(conflict){CONFLICT={remote:conflict};SYNC={state:"conflict"}}else if(dirty)schedulePush(0);
    finishUnlock();return}
  catch(err){if(b){b.disabled=false;b.textContent="Unlock"}$("lockerr").textContent=err&&err.code==="newer"?NEWER_MSG:"Wrong passcode.";return}
  if(b){b.disabled=false;b.textContent="Unlock"}$("lockerr").textContent="Wrong passcode."},
 async lock(reason){log(reason||"Locked");S.lockNote=reason&&/inactivity/i.test(reason)?"Locked automatically after a period without activity, to keep your notes private.":"";await saveQ;await push();try{alTick()}catch(e){}VAULT=null;db=blank();applyTheme();S={...S,unlocked:false,ath:false,aedit:null,disc:false,dd:null,view:"home",id:null,tb:null,re:null,cp:null,restore:null,pending:null,edit:null,history:null};if(USER)loadVault();else render()},
 /* ---- account */
 authView(v){if(v!=="sent")dropSignup();S.authView=v;S.authMsg=null;render();window.scrollTo(0,0);setTimeout(()=>{const i=document.querySelector(".auth input");i&&i.focus()},0)},
 async signIn(e){e.preventDefault();const f=new FormData(e.target),btn=e.target.querySelector("button:not(.rv)");btn.disabled=true;
  let tok;try{tok=await capGate(btn)}catch(x){btn.disabled=false;authMsg({err:true,t:capMsg(x)});return}
  const {error}=await DATA.auth.signIn((f.get("email")||"").trim(),f.get("password")||"",tok);btn.disabled=false;
  if(error){authMsg({err:true,t:/captcha/i.test(error.message)?CAP_FAIL:/confirm/i.test(error.message)?"Confirm your email first: open the link we sent you.":/invalid/i.test(error.message)?"Email or password is not correct.":error.message,email:(f.get("email")||"").trim(),resend:/confirm/i.test(error.message)})}},
 async signUp(e){e.preventDefault();const f=new FormData(e.target),email=(f.get("email")||"").trim(),p=f.get("password")||"",p2=f.get("password2")||"";
  if(p.length<8){authMsg({err:true,t:"Use at least 8 characters for your password."});return}
  if(p!==p2){authMsg({err:true,t:"The two passwords do not match."});return}
  if(!f.get("agree")){authMsg({err:true,t:"Please agree to the Terms of Use, Privacy Policy and Clinical Disclaimer to create an account."});return}
  const btn=e.target.querySelector("button[type=submit]")||e.target.querySelector("button:not(.rv)");btn.disabled=true;
  let tok;try{tok=await capGate(btn)}catch(x){btn.disabled=false;authMsg({err:true,t:capMsg(x)});return}
  const {error}=await DATA.auth.signUp(email,p,legalData(),tok);btn.disabled=false;
  if(error){authMsg({err:true,t:/captcha/i.test(error.message)?CAP_FAIL:error.message});return}
  S.sentKind="signup";S.authView="sent";S.authMsg={t:"We sent a confirmation link to "+email+". Open it on any device. This screen carries on by itself once you have.",email,resend:true};
  PEND_SIGNUP={email,p,tries:0};render();signupWatch()},
 async continueSignup(manual){const w=PEND_SIGNUP;if(!w||S.auth==="in"||signupBusy)return;
  if(capOn()&&!manual)return;   /* a silent background sign-in cannot pass the human check, so the person taps Continue instead */
  signupBusy=true;
  try{let tok="";if(capOn()){try{tok=await capGate(null)}catch(x){toast(capMsg(x));return}}
   const {error}=await DATA.auth.signIn(w.email,w.p,tok);
   if(!error){PEND_SIGNUP=null;clearTimeout(signupT);return}
   if(/captcha/i.test(error.message||"")){if(manual)toast(CAP_FAIL);return}
   if(/confirm/i.test(error.message||"")){if(manual)toast("Not confirmed yet. Open the link in the email, then tap this again.");return}
   PEND_SIGNUP=null;clearTimeout(signupT);S.authView="signin";S.authMsg={err:true,t:"Please sign in with your email and password.",email:w.email};render()}
  catch(e){if(manual)toast("Could not reach SPPS. Check your connection and try again.")}
  finally{signupBusy=false}},
 scrollTo(id){const e=$(id);if(e)e.scrollIntoView({behavior:"smooth"})},
 toggle(k){if(k==="athAll"||k==="ovAllM"){S[k]=!S[k];render()}},
 retryVault(){loadVault()},
 reveal(id,btn,also){const i=$(id);if(!i)return;const show=i.type==="password";i.type=show?"text":"password";
  const o=also&&$(also);if(o)o.type=i.type;
  btn.textContent=show?"Hide":"Show";btn.setAttribute("aria-pressed",show);i.focus()},
 pwCheck(a,b,fb,noun){const p=($(a)||{}).value||"",q=($(b)||{}).value||"",el=$(fb),m=$(fb+"m");if(!el)return;
  const s=pwScore(p),lab=["","Okay: longer is stronger","Good","Strong","Very strong"],col=["var(--bad)","var(--gold)","var(--teal)","var(--ok)","var(--ok)"];
  if(m){m.style.width=p?Math.max(12,s*25)+"%":"0";m.style.background=col[s]}
  const first=!p?"":p.length<8?`<span class="bad">At least 8 characters (${8-p.length} more)</span>`:lab[s];
  const match=!q?"":q===p?` · <span class="ok">✓ ${noun}s match</span>`:` · <span class="bad">${noun}s don't match yet</span>`;
  el.innerHTML=first+match},
 caps(e){const w=$("capsw");if(w&&e.getModifierState)w.textContent=e.getModifierState("CapsLock")?"Caps Lock is on":""},
 async acceptLegal(e){e.preventDefault();if(!new FormData(e.target).get("agree")){authMsg({err:true,t:"Please tick the box to agree before continuing."});return}
  const btn=e.target.querySelector("button:not(.rv)");btn.disabled=true;const {data,error}=await DATA.auth.setMeta(legalData());btn.disabled=false;
  if(error){authMsg({err:true,t:navigator.onLine?error.message:"You're offline. Connect to the internet to accept and continue."});return}
  USER.meta=(data&&data.user&&data.user.user_metadata)||{...USER.meta,...legalData()};recordAcceptance();render()},
 async resend(){const em=S.authMsg&&S.authMsg.email;if(!em)return;let tok;try{tok=await capGate(null)}catch(x){toast(capMsg(x));return}
  const {error}=await DATA.auth.resendConfirmation(em,tok);toast(error?(/captcha/i.test(error.message)?CAP_FAIL:error.message):"Confirmation link sent again to "+em+".")},
 capRetry(){CAP.ready=null;capMount()},
 async forgot(e){e.preventDefault();const email=(new FormData(e.target).get("email")||"").trim();const btn=e.target.querySelector("button:not(.rv)");btn.disabled=true;
  let tok;try{tok=await capGate(btn)}catch(x){btn.disabled=false;authMsg({err:true,t:capMsg(x)});return}
  const {error}=await DATA.auth.sendReset(email,tok);btn.disabled=false;
  S.sentKind="reset";S.authView="sent";S.authMsg=error?{err:true,t:/captcha/i.test(error.message)?CAP_FAIL:error.message}:{t:"If an account exists for "+email+", we sent a link to set a new password. It works once and expires after an hour."};render()},
 async newPassword(e){e.preventDefault();const f=new FormData(e.target),p=f.get("password")||"",p2=f.get("password2")||"";
  if(p.length<8){toast("Use at least 8 characters.");return}if(p!==p2){toast("The two passwords do not match.");return}
  const {error}=await DATA.auth.setPassword(p);if(error){toast(error.message);return}
  S.recovery=false;render();toast("Password changed. Your sign-in password is separate from your records passcode.")},
 async createVault(e){e.preventDefault();const f=new FormData(e.target),p=f.get("np")||"",p2=f.get("np2")||"";
  if(p.length<8){toast("Use at least 8 characters.");return}if(p!==p2){toast("The two passcodes do not match.");return}
  if(!f.get("ack")){toast("Please confirm you understand the passcode cannot be recovered.");return}
  const btn=e.target.querySelector("button[type=submit]");btn.disabled=true;btn.textContent="Setting up…";
  let start=blank();const lg=legacyRaw();
  if(lg&&f.get("bring")){try{if(lg.enc){const op=f.get("op")||p;start=hydrate(await openEnv(lg,await deriveKey(op,lg.salt)))}else start=hydrate(lg);S.importedLegacy=true}catch(err){btn.disabled=false;btn.textContent="Create my encrypted record";toast("That is not the passcode used for this device's earlier records.");return}}
  let existing=null;try{existing=await fetchRemote()}catch(err){btn.disabled=false;btn.textContent="Create my encrypted record";toast("You're offline. Connect to the internet to create your record.");return}
  if(existing){btn.disabled=false;PENDING={cache:null,remote:existing,offline:false};S.lockNote="A records passcode was already set on another device. Enter that passcode.";S.vaultState="locked";render();return}
  vaultSalt=rnd(16);VAULT=await deriveKey(p,vaultSalt);REMOTE_V=0;db=start;S.unlocked=true;
  log(S.importedLegacy?"Created account record from this device's records":"Created account record");finishUnlock();toast("Your encrypted record is ready. Use the same passcode on every device.")},
 async signOut(){await saveQ;await push();const c=readCache();if(c&&c.dirty&&!confirm("Some changes have not reached your account yet (no connection). Sign out anyway and lose them on this device?"))return;
  if(alCfg().bg)await wpOffSafe();
  localStorage.removeItem(cacheKey());await DATA.auth.signOut();signedOutReset();S.auth="out";render();toast("Signed out. Records were removed from this device; they stay safe in your account.")},
 async changeLogin(e){e.preventDefault();const f=new FormData(e.target),p=f.get("lp")||"",p2=f.get("lp2")||"";if(p.length<8){toast("Use at least 8 characters.");return}if(p!==p2){toast("The two passwords do not match.");return}
  const {error}=await DATA.auth.setPassword(p);if(error){toast(error.message);return}e.target.reset();log("Changed sign-in password");toast("Sign-in password changed.")},
 async deleteAccount(){if(prompt("This permanently deletes your SPPS account and every record in it, on every device. Type DELETE to confirm.")!=="DELETE")return;
  const {error}=await DATA.account.remove();if(error){toast("Could not delete the account: "+error.message);return}
  localStorage.removeItem(cacheKey());await DATA.auth.signOut();signedOutReset();S.auth="out";render();toast("Account and all records deleted.")},
 async resetRecords(){if(prompt("Start again with an empty record? Your encrypted records and their history will be deleted from your account. Type DELETE to confirm.")!=="DELETE")return;
  const w=await DATA.vault.wipe(USER.id);
  if(w.error){toast("Could not reset: "+w.error.message);return}localStorage.removeItem(cacheKey());PENDING={cache:null,remote:null};S.vaultState="none";render();toast("Records cleared. Choose a new passcode.")},
 /* ---- sync conflicts and history */
 async keepMine(){const r=CONFLICT.remote;if(r.envelope.salt!==vaultSalt){toast("The other version uses a different passcode; choose Use the other version.");return}REMOTE_V=r.version;CONFLICT=null;SYNC={state:"saving"};log("Kept this device's version after a sync conflict");render()},
 async useTheirs(){const r=CONFLICT.remote;CONFLICT=null;if(r.envelope.salt!==vaultSalt){relock(r);return}
  try{db=hydrate(await openEnv(r.envelope,VAULT));REMOTE_V=r.version;writeCache(r.envelope,false);SYNC={state:"saved",at:new Date()};render();toast("Loaded the version from your "+(r.updated_by_device||"other device")+".")}catch(e){relock(r)}},
 async exportMine(){await saveQ;const c=readCache();if(!c)return;const blob=new Blob([JSON.stringify(c.env)],{type:"application/json"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="spps-backup-encrypted-this-device-"+today()+".json";a.click()},
 async loadHistory(){S.history="loading";render();const {data,error}=await DATA.vault.history();S.history=error?{err:error.message}:data;render()},
 async restoreVersion(id){const {data,error}=await DATA.vault.version(id);if(error||!data){toast("Could not load that version.");return}
  if(data.envelope.salt!==vaultSalt){toast("That version used an earlier passcode, so it can't be opened with the current one.");return}
  if(!confirm("Replace your current records with the version saved "+new Date(data.saved_at).toLocaleString()+"? The current version stays in history."))return;
  try{db=hydrate(await openEnv(data.envelope,VAULT));log("Restored an earlier version ("+new Date(data.saved_at).toLocaleString()+")");S.history=null;render();toast("Earlier version restored. Look through your records to check it is the one you wanted.")}catch(e){toast(e&&e.code==="newer"?NEWER_MSG:"Could not open that version.")}},
 addAthlete(e){e.preventDefault();const f=new FormData(e.target);const a={id:uid(),name:f.get("name").trim(),sport:f.get("sport").trim(),level:f.get("level").trim(),start:f.get("start")||today(),goals:[],presenting:"",consent:{recorded:false,coach:false,name:false,coachName:"",fields:{...SHARE_DEFAULT},date:"",note:""}};
  if(!a.name)return;const bd=applyDetails(a,f);if(bd){bad(e,bd);return}db.athletes.push(a);fillUidc(db);log("Created athlete record",a.id);persistStorage();A.go("athlete",a.id,"record");toast("Record created. Next: goals and sharing rules.")},
 saveRecord(e){e.preventDefault();const a=ath(S.id),f=new FormData(e.target);a.name=f.get("name").trim();a.sport=f.get("sport").trim();a.level=f.get("level").trim();a.start=f.get("start");a.presenting=f.get("presenting");
  const bd=applyDetails(a,f);if(bd){bad(e,bd);return}
  a.goals=f.get("goals").split("\n").map(x=>x.trim()).filter(Boolean);a.goalsDone=(Array.isArray(a.goalsDone)?a.goalsDone:[]).filter(g=>a.goals.includes(g));log("Edited record",a.id);render();toast("Record saved")},
 saveConsent(e){e.preventDefault();const a=ath(S.id),f=new FormData(e.target);
  a.consent={recorded:true,coach:f.get("coach")==="yes",name:f.get("rname")==="yes",coachName:f.get("coachName").trim(),date:f.get("date")||today(),note:f.get("note").trim(),fields:Object.fromEntries(SHARE_ITEMS.map(([k])=>[k,["yes","ask","no"].includes(f.get("r_"+k))?f.get("r_"+k):"no"]))};
  log("Updated sharing rules",a.id);render();toast("Sharing rules saved")},
 draft(form){clearTimeout(draftT);draftT=setTimeout(()=>{const f=new FormData(form);const d={date:f.get("date"),mood:f.get("mood")||"",note:f.get("note"),athNote:f.get("athNote"),tags:f.getAll("tag"),ivIds:f.getAll("iv"),ivAdd:f.getAll("ivAdd"),nextStep:f.get("nextStep"),cue:f.get("cue"),due:f.get("due"),dueTime:f.get("dueTime")};
  if(d.note||d.athNote||d.nextStep||d.cue){db.drafts[S.id]={...d,ts:new Date().toISOString()}}else delete db.drafts[S.id];save();const m=$("dmsg");if(m)m.textContent=db.drafts[S.id]?"Draft saved on this device "+new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}):""},400)},
 discardDraft(){delete db.drafts[S.id];save();render();toast("Draft discarded")},
 autoDue(el){const i=el.form.querySelector("input[name=due]");if(i&&el.value.trim()&&!i.value){i.value=addDays(today(),7);const h=$("duehint");if(h)h.textContent="Follow-up set for "+fmt(i.value)+". Change it if you need to."}},
 due(n){const i=document.querySelector('input[name=due]');if(i){i.value=addDays(today(),n);A.draft(i.form)}},
 pickStep(t){const i=document.querySelector('input[name=nextStep]');if(i){i.value=t;i.focus();A.draft(i.form)}},
 addSession(e){e.preventDefault();const f=fdOf(e.target);const s={id:uid(),athleteId:S.id,date:f.get("date")||today(),note:f.get("note"),mood:f.get("mood")?+f.get("mood"):null,nextStep:f.get("nextStep").trim(),cue:(f.get("cue")||"").trim(),done:false};
  const due=f.get("due")||"",dueTime=due?(f.get("dueTime")||""):"";
  if(s.nextStep&&!due){toast("Add a follow-up date for the next step");e.target.querySelector('input[name=due]').focus();return}
  const an=(f.get("athNote")||"").trim(),tg=f.getAll("tag").filter(x=>NOTE_TAGS.some(t=>t[0]===x));
  if(tg.length&&!an){toast("Write the note for the athlete, or untick the tags.");e.target.querySelector("textarea[name=athNote]").focus();return}
  s.athleteNote=an;s.tags=an?tg:[];s.readOn="";
  const finish=()=>{s.ivIds=ivRead(f);if(s.nextStep&&due){const q=apAdd({athleteId:S.id,date:due,apTime:dueTime,what:"followup",sessionId:s.id});s.apptId=q.id}
    db.sessions.push(s);delete db.drafts[S.id];log("Added session note",S.id);S.edit=null;render();toast(s.nextStep?"Session saved. Next follow-up "+fmtST(due,dueTime)+"."+(dueTime?remTxt():""):"Session saved."+(apLive().some(q=>q.athleteId===S.id&&q.date>=today())?"":" Nothing is booked yet. Book the next appointment when a date is agreed."))};
  if(s.nextStep&&due&&dueTime)apGuard({athleteId:S.id,date:due,apTime:dueTime,ignore:null},finish,t=>{apSetField(e.target,"dueTime",t);toast("Time set to "+tmS(t)+". Save the session again to confirm.")});else finish()},
 doneStep(id){const x=db.sessions.find(y=>y.id===id);if(!x)return;undoable("Mark next step done",()=>{x.done=true;x.doneDate=today();log("Marked next step done",x.athleteId)},"Marked done: "+x.nextStep)},
 stepReopen(id){const x=db.sessions.find(y=>y.id===id);if(!x||!x.done)return;undoable("Reopen a session",()=>{x.done=false;delete x.doneDate;log("Reopened a session",x.athleteId)},"Reopened. You can edit it again.")},
 /* ---- appointments */
 apBook(athleteId,date){apBookForm(athleteId||"",date||"")},
 apSaveBook(e){e.preventDefault();const f=new FormData(e.target),aid=f.get("athleteId"),date=f.get("date")||"",tm=f.get("apTime")||"",len=+f.get("len")||0,what=f.get("what")==="session"?"session":"followup",note=(f.get("note")||"").trim().slice(0,500);
  if(!ath(aid)){toast("Choose the athlete.");return}
  if(!apWhenOk(date,tm,e.target))return;
  apGuard({athleteId:aid,date,apTime:tm,len,ignore:null},()=>{closeModal();undoable("Book an appointment",()=>{apAdd({athleteId:aid,date,apTime:tm,len,what,note});S.apd=date;log("Booked an appointment",aid)},"Booked "+ath(aid).name+" · "+fmtST(date,tm)+(tm?"."+remTxt():" (time to be fixed). Set the time once you have agreed it."))},t=>apSetField(e.target,"apTime",t))},
 apTime(id){const q=db.appts.find(x=>x.id===id);if(!q||q.st!=="booked")return;apTimeForm(q)},
 apSaveTime(e,id){e.preventDefault();const q=db.appts.find(x=>x.id===id);if(!q||q.st!=="booked"){closeModal();return}const f=new FormData(e.target),tm=f.get("apTime")||"",len=+f.get("len")||0;
  if(!tm){toast("Pick a time.");return}if(!apWhenOk(q.date,tm,e.target))return;
  apGuard({athleteId:q.athleteId,date:q.date,apTime:tm,len,ignore:q.id},()=>{closeModal();undoable("Set appointment time",()=>{q.apTime=tm;q.len=len&&len!==apLenDef()?len:null;log("Set an appointment time",q.athleteId)},"Time set: "+fmtST(q.date,tm)+"."+remTxt())},t=>apSetField(e.target,"apTime",t))},
 apMove(id){const q=db.appts.find(x=>x.id===id);if(!q||q.st!=="booked")return;apMoveForm(q)},
 apSaveMove(e,id){e.preventDefault();const q=db.appts.find(x=>x.id===id);if(!q||q.st!=="booked"){closeModal();return}const f=new FormData(e.target),date=f.get("date")||"",tm=f.get("apTime")||"",len=+f.get("len")||0,by=f.get("by")==="me"?"me":"athlete",note=(f.get("note")||"").trim().slice(0,500);
  if(!apWhenOk(date,tm,e.target))return;
  if(date===q.date&&tm===(q.apTime||"")&&(len||0)===(q.len||0)){toast("That is the same date and time.");return}
  apGuard({athleteId:q.athleteId,date,apTime:tm,len,ignore:q.id},()=>{closeModal();undoable("Move an appointment",()=>{apLog(q,{res:"moved",by,note,to:{due:date,dueTime:tm}});q.date=date;q.apTime=tm;q.len=len&&len!==apLenDef()?len:null;S.apd=date;log("Moved an appointment",q.athleteId)},"Moved to "+fmtST(date,tm)+". Let "+ath(q.athleteId).name+" know the new time."+(tm?remTxt():""))},t=>apSetField(e.target,"apTime",t))},
 apHeld(id){const q=db.appts.find(x=>x.id===id);if(!q||q.st!=="booked")return;undoable("Mark appointment attended",()=>{apLog(q,{res:"held"});q.st="held";q.by="";q.closedOn=stampNow();log("Marked an appointment attended",q.athleteId)},"Marked attended: "+ath(q.athleteId).name+", "+fmtT(q.date,q.apTime)+"."+apNextTxt(q.athleteId,q.id))},
 apOut(id){const q=db.appts.find(x=>x.id===id);if(!q||q.st!=="booked")return;apOutForm(q)},
 apSaveOut(e,id){e.preventDefault();const q=db.appts.find(x=>x.id===id);if(!q||q.st!=="booked"){closeModal();return}const f=new FormData(e.target),res=f.get("res"),by=res==="noshow"?"athlete":(f.get("by")==="me"?"me":"athlete"),date=f.get("date")||"",tm=date?(f.get("apTime")||""):"",len=+f.get("len")||0,note=(f.get("note")||"").trim().slice(0,500);
  if(res!=="noshow"&&res!=="cancelled"){toast("Choose what happened.");return}
  const done=()=>{closeModal();const label=res==="noshow"?"Recorded an appointment that was not attended":"Cancelled an appointment";
    undoable(label,()=>{apLog(q,{res,by,note,...(date?{to:{due:date,dueTime:tm}}:{})});q.st=res;q.by=by;q.closedOn=stampNow();if(note)q.note=note;
      if(date){const n=apAdd({athleteId:q.athleteId,date,apTime:tm,len,what:q.what,sessionId:q.sessionId});const sx=db.sessions.find(y=>y.apptId===q.id);if(sx)sx.apptId=n.id;S.apd=date}
      log(label,q.athleteId)},date?"Recorded. Rebooked "+fmtST(date,tm)+"."+(tm?remTxt():""):"Recorded. Nothing is booked yet, so "+ath(q.athleteId).name+" is listed under Needs rebooking. Check in when you are ready, then book from the Appointments tab.")};
  if(!date){done();return}
  if(!apWhenOk(date,tm,e.target))return;
  apGuard({athleteId:q.athleteId,date,apTime:tm,len,ignore:q.id},done,t=>apSetField(e.target,"apTime",t))},
 apReopen(id){const q=db.appts.find(x=>x.id===id);if(!q||q.st==="booked")return;undoable("Reopen an appointment",()=>{apLog(q,{res:"reopened"});q.st="booked";q.by="";delete q.closedOn;log("Reopened an appointment",q.athleteId)},"Reopened. It is booked again for "+fmtT(q.date,q.apTime)+". Record the outcome once it has taken place.")},
 apDel(id){const q=db.appts.find(x=>x.id===id);if(!q)return;undoable("Remove an appointment",()=>{db.appts=db.appts.filter(x=>x.id!==id);db.sessions.forEach(x=>{if(x.apptId===id)x.apptId=""});log("Removed an appointment",q.athleteId)},"Appointment removed")},
 apCalMove(n){const c=S.apm||{y:new Date().getFullYear(),m:new Date().getMonth()},d=new Date(c.y,c.m+n,1);S.apm={y:d.getFullYear(),m:d.getMonth()};S.apd=null;render()},
 apDay(d){S.apd=S.apd===d?null:d;render()},
 clashGo(){const g=CLASHP&&CLASHP.go;closeClash();if(g)g()},
 clashPick(t){const f=CLASHP&&CLASHP.setTime;closeClash();if(f)f(t)},
 clashChange(){closeClash()},
 closeModal(){closeModal()},
 ovlBack(e){if(e.target&&e.target.classList&&e.target.classList.contains("ovl")){const id=e.target.parentElement&&e.target.parentElement.id;if(id==="clashroot")closeClash();else closeModal()}},
 editSession(id){const s0=db.sessions.find(x=>x.id===id);if(!s0||s0.done){toast("This session is marked done, so it is locked. Use Reopen if it needs correcting.");return}S.sedit=id;render();setTimeout(()=>{const el=document.querySelector("#sedit textarea");el&&el.focus()},0)},
 cancelEdit(){S.sedit=null;render()},
 saveSession(e){e.preventDefault();const s=db.sessions.find(x=>x.id===S.sedit);if(!s)return;if(s.done){S.sedit=null;render();toast("This session is marked done, so it is locked. Use Reopen if it needs correcting.");return}const f=fdOf(e.target),ns=(f.get("nextStep")||"").trim(),due=f.get("due")||"",dueTime=due?(f.get("dueTime")||""):"";
  if(!f.get("date")){toast("Add the session date.");return}
  const q0=apOf(s);
  if(ns&&!due&&(!q0||q0.st==="booked")){toast("Add a follow-up date for the next step");e.target.querySelector("input[name=due]").focus();return}
  const an=(f.get("athNote")||"").trim(),tg=f.getAll("tag").filter(x=>NOTE_TAGS.some(t=>t[0]===x));
  if(tg.length&&!an){toast("Write the note for the athlete, or untick the tags.");e.target.querySelector("textarea[name=athNote]").focus();return}
  const sa=stepAt(s),dateChanged=!!ns&&!!due&&(!q0||q0.st!=="booked"||q0.date!==due||(q0.apTime||"")!==dueTime);
  const commit=()=>{
    const ivBefore=JSON.stringify(s.ivIds||[]);s.ivIds=ivRead(f);const ivCh=JSON.stringify(s.ivIds)!==ivBefore;
    if(an!==(s.athleteNote||""))s.readOn="";
    const was=JSON.stringify([s.date,s.note||"",s.mood==null?null:s.mood,s.cue||"",s.nextStep||"",sa.due,sa.dueTime,s.athleteNote||"",s.tags||[]]);
    s.athleteNote=an;s.tags=an?tg:[];
    s.date=f.get("date");s.note=f.get("note")||"";s.mood=f.get("mood")?+f.get("mood"):null;s.cue=(f.get("cue")||"").trim();s.nextStep=ns;
    if(!ns){if(q0&&q0.st==="booked")s.apptId=""}   /* step removed: the booked appointment stays on the calendar on its own */
    else if(dateChanged){if(q0&&q0.st==="booked"){apLog(q0,{res:"moved",by:"me",to:{due,dueTime}});q0.date=due;q0.apTime=dueTime}else{const n=apAdd({athleteId:s.athleteId,date:due,apTime:dueTime,what:"followup",sessionId:s.id});s.apptId=n.id}}
    const now=stepAt(s),changed=JSON.stringify([s.date,s.note,s.mood,s.cue,s.nextStep,now.due,now.dueTime,s.athleteNote,s.tags])!==was;if(changed){s.editedOn=new Date().toISOString();s.edits=(s.edits||0)+1}
    log("Edited session note",s.athleteId);S.sedit=null;save();render();toast(changed?"Session updated and marked as edited.":ivCh?"Interventions updated.":"Nothing was changed.")};
  if(dateChanged&&dueTime)apGuard({athleteId:s.athleteId,date:due,apTime:dueTime,ignore:q0&&q0.st==="booked"?q0.id:null},commit,t=>{apSetField(e.target,"dueTime",t);toast("Time set to "+tmS(t)+". Save changes again to confirm.")});else commit()},
 waHide(){S.waHide=today();render()},
 goalTick(i){const a=ath(S.id);if(!a||!(a.goals||[])[i])return;const g=a.goals[i],dn=Array.isArray(a.goalsDone)?a.goalsDone:[],was=dn.includes(g),gp=goalProg(a),n=gp.done+(was?-1:1);
  undoable(was?"Reopen a goal":"Mark a goal as reached",()=>{a.goalsDone=was?dn.filter(x=>x!==g):dn.concat([g]);log(was?"Reopened a goal":"Marked a goal as reached",a.id)},
   was?"Goal reopened. "+n+" of "+gp.total+" reached.":n===gp.total?"All "+gp.total+" goals reached. When you and "+a.name+" are ready, edit the goals to set the next ones.":"Goal reached. "+n+" of "+gp.total+" so far.")},
 ivKey(e,pre){if(e.key==="Enter"&&!e.isComposing){e.preventDefault();A.ivAddTag(pre)}},
 ivAddTag(pre){const inp=$(pre+"n"),box=$(pre+"p");if(!inp||!box)return;const nm=inp.value.trim().replace(/\s+/g," ").slice(0,60);if(!nm){inp.focus();return}
  const form=inp.closest("form")||document,low=nm.toLowerCase(),ex=db.ivs.find(y=>y.name.toLowerCase()===low),
   cb=ex&&[...form.querySelectorAll("input[name=iv]")].find(c=>c.value===ex.id),
   used=form.querySelectorAll("input[name=iv]:checked,input[name=ivAdd]").length,
   same=[...box.querySelectorAll("input[name=ivAdd]")].some(x=>x.value.toLowerCase()===low);
  if(same||(cb&&cb.checked)){inp.value="";inp.focus();toast((cb?ex.name:nm)+" is already on this session.");return}
  if(used>=12){toast("Up to 12 interventions on one session.");inp.focus();return}
  if(cb){cb.checked=true;const dt=cb.closest("details");if(dt)dt.open=true;inp.value="";inp.focus();inp.dispatchEvent(new Event("input",{bubbles:true}));toast("Ticked "+ex.name+" from your list.");return}
  box.insertAdjacentHTML("beforeend",ivPend(nm));inp.value="";inp.focus();inp.dispatchEvent(new Event("input",{bubbles:true}))},
 ivDrop(btn){const c=btn&&btn.closest(".ivp");if(!c)return;const form=c.closest("form"),inp=form&&form.querySelector("input[name=ivNew]");c.remove();if(inp){inp.focus();inp.dispatchEvent(new Event("input",{bubbles:true}))}},
 ivSession(id){const x=db.sessions.find(y=>y.id===id);if(x)ivForm(x)},
 ivSaveSession(e,id){e.preventDefault();const x=db.sessions.find(y=>y.id===id);if(!x){closeModal();return}x.ivIds=ivRead(fdOf(e.target));log("Updated interventions on a session",x.athleteId);save();closeModal();render();toast(x.ivIds.length?"Interventions saved.":"Interventions cleared.")},
 ivAdd(e){e.preventDefault();const nm=(new FormData(e.target).get("name")||"").trim().slice(0,60);if(!nm)return;const x=db.ivs.find(y=>y.name.toLowerCase()===nm.toLowerCase());
  if(x){if(x.on){toast("That one is already in your list.");return}x.on=true;save();render();toast("Restored "+x.name+".");return}
  db.ivs.push({id:"i"+uid(),name:nm,on:true});save();render();toast("Added "+nm+".")},
 ivRename(id,el){const x=db.ivs.find(y=>y.id===id);if(!x)return;const nm=(el.value||"").trim().slice(0,60);
  if(!nm){render();toast("A name is needed.");return}
  if(db.ivs.some(y=>y.id!==id&&y.name.toLowerCase()===nm.toLowerCase())){render();toast("Another intervention already has that name.");return}
  if(nm!==x.name){x.name=nm;save();render();toast("Renamed. Past sessions keep the tag.")}},
 ivToggle(id){const x=db.ivs.find(y=>y.id===id);if(!x)return;x.on=!x.on;save();render();toast(x.on?"Restored.":"Archived. Past sessions keep the tag.")},
 ivDel(id){const x=db.ivs.find(y=>y.id===id);if(!x)return;if(ivUsed(id)){toast("Sessions use this one. Archive it instead.");return}undoable("Delete an intervention",()=>{db.ivs=db.ivs.filter(y=>y.id!==id)},"Deleted "+x.name)},
 delSession(id){const s=db.sessions.find(x=>x.id===id);undoable("Delete session note",()=>{db.sessions=db.sessions.filter(x=>x.id!==id);log("Deleted session note",s.athleteId)},"Session note deleted")},
 addAssess(e){e.preventDefault();const f=new FormData(e.target);const sc=parseFloat(f.get("score"));if(isNaN(sc)){toast("Enter a numeric score.");return}
  const inst=f.get("instrument").trim();if(asmt(S.id).some(x=>x.instrument===inst&&isProf(x))){toast("That name is a profile factor. Use Importance and rating, or a different name.");return}const has=asmt(S.id).some(x=>x.instrument===inst);
  db.assessments.push({id:uid(),athleteId:S.id,date:f.get("date")||today(),instrument:inst,mid:measureId(inst),score:sc,dir:f.get("dir"),baseline:f.get("baseline")==="on"||!has});
  log("Added assessment score",S.id);render();toast("Score saved"+(has?"":" as baseline"))},
 asMode(m){S.asMode=m;render()},
 gapPrev(f){const i=parseFloat(f.importance.value),r=parseFloat(f.score.value),el=document.getElementById("gapp");if(!el)return;if(isNaN(i)||isNaN(r)){el.textContent="Gap: enter both values.";return}const o=gapOf({importance:i,score:r});el.textContent="Gap: "+(o.g>0?"+":"")+o.g+" points, "+(o.p>0?"+":"")+o.p+"% of the scale"+(o.g<0?" (rating is above importance)":"")+"."},
 addProfile(e){e.preventDefault();const f=new FormData(e.target),im=parseFloat(f.get("importance")),sc=parseFloat(f.get("score")),inst=(f.get("instrument")||"").trim();
  if(!inst){toast("Name the factor.");return}if(isNaN(im)||isNaN(sc)||im<0||im>10||sc<0||sc>10){toast("Importance and self-rating must each be between 0 and 10.");return}
  const prior=asmt(S.id).filter(x=>x.instrument===inst);if(prior.some(x=>!isProf(x))){toast("That name is already used for a single score. Use a different factor name.");return}
  db.assessments.push({id:uid(),athleteId:S.id,date:f.get("date")||today(),instrument:inst,mid:measureId(inst),score:sc,importance:im,kind:"profile",dir:"higher",baseline:f.get("baseline")==="on"||!prior.length});
  log("Added performance profile score",S.id);render();toast("Saved. Gap "+gapTxt({importance:im,score:sc})+".")},
 delAssess(id){const x=db.assessments.find(q=>q.id===id);undoable("Delete assessment score",()=>{db.assessments=db.assessments.filter(q=>q.id!==id);log("Deleted assessment score",x.athleteId)},"Score deleted")},
 editScore(id){S.aedit=id;render();setTimeout(()=>{const el=document.querySelector("#aedit input[name=score]");el&&el.focus()},0)},
 cancelScore(){S.aedit=null;render()},
 saveScore(e){e.preventDefault();const x=db.assessments.find(q=>q.id===S.aedit);if(!x)return;const f=new FormData(e.target),sc=parseFloat(f.get("score")),prof=isProf(x),im=prof?parseFloat(f.get("importance")):null;
  if(!f.get("date")){toast("Add the date.");return}if(isNaN(sc)){toast("Enter a numeric score.");return}
  if(prof&&(isNaN(im)||im<0||im>10||sc<0||sc>10)){toast("Importance and self-rating must each be between 0 and 10.");return}
  const was=JSON.stringify([x.date,x.score,x.importance,x.dir]);x.date=f.get("date");x.score=sc;if(prof)x.importance=im;else if(f.get("dir"))x.dir=f.get("dir");
  const ch=JSON.stringify([x.date,x.score,x.importance,x.dir])!==was;if(ch){x.editedOn=new Date().toISOString();x.edits=(x.edits||0)+1;log("Edited assessment score",x.athleteId)}
  S.aedit=null;save();render();toast(ch?"Score updated and marked as edited.":"Nothing was changed.")},
 setBase(id){const x=db.assessments.find(q=>q.id===id);db.assessments.forEach(q=>{if(q.athleteId===x.athleteId&&q.instrument===x.instrument)q.baseline=false});x.baseline=true;log("Changed baseline",x.athleteId);render()},
 jg(el,limit){const o=$("jg_"+el.name);if(o)o.innerHTML=jargonHTML(el.value,limit)},
 previewShare(e){e.preventDefault();const f=new FormData(e.target);
  S.pending={concerns:f.get("concerns")||"",readiness:f.get("readiness")||"",support:f.get("support")||"",how:f.get("how"),scores:f.getAll("sc"),mood:f.get("inc_mood")==="on",ap:SHARE_ITEMS.map(x=>x[0]).filter(k=>f.get("ap_"+k)==="on")};
  const n=snapFor(ath(S.id),S.pending);if(!Object.values(n).some(v=>v&&(!Array.isArray(v)||v.length))){toast("Nothing to share yet. Fill in at least one item.");return}
  S.edit="preview";render();window.scrollTo(0,0)},
 editShare(){S.edit=null;render()},
 confirmShare(){const a=ath(S.id),p=S.pending,snap=snapFor(a,p),seen=!!($("seenchk")&&$("seenchk").checked);
  const approved=SHARE_ITEMS.map(x=>x[0]).filter(k=>rule(a.consent,k)==="ask"&&p.ap.includes(k)&&snap[k==="mood"?"moodSum":k]!=null);
  db.shares.unshift({id:uid(),athleteId:S.id,date:today(),to:a.consent.coachName||"Coach",snap,how:p.how,seen,approved});log("Coach summary shared ("+p.how+(seen?", athlete saw it first":"")+")",S.id);S.pending=null;S.edit="sheet:"+db.shares[0].id;render();toast("Summary logged as shared")},
 discOpen(on){S.disc=!!on;S.dd=null;render()},
 discDraft(f){S.dd=Object.fromEntries(new FormData(f))},
 addDisc(e){e.preventDefault();const f=new FormData(e.target),g=k=>(f.get(k)||"").trim();
  if(!f.get("date")||!g("toWho")||!g("role")||!g("reason")||!g("shared")){toast("Fill in the date, who you told, their role, your reason and what you shared.");return}
  if(f.get("informed")==="no"&&!g("informedWhy")){toast("Say why the athlete was not told.");return}
  if(!f.get("own")){toast("Tick to confirm this was your own decision.");return}
  db.disclosures=db.disclosures||[];db.disclosures.push({id:uid(),athleteId:S.id,date:f.get("date"),toWho:g("toWho"),role:g("role"),reasonType:f.get("reasonType"),reason:g("reason"),shared:g("shared"),via:f.get("via"),informed:f.get("informed"),informedWhy:g("informedWhy"),decidedBy:db.settings.practitioner||"",ts:new Date().toISOString(),follow:[]});
  log("Recorded a safety disclosure made without consent",S.id);S.disc=false;S.dd=null;save();render();toast("Disclosure recorded. Nothing was sent from this app.")},
 addDiscNote(e,id){e.preventDefault();const x=(db.disclosures||[]).find(q=>q.id===id),t=(new FormData(e.target).get("text")||"").trim();if(!x||!t){toast("Write the follow-up note first.");return}
  x.follow=x.follow||[];x.follow.push({date:today(),text:t,ts:new Date().toISOString()});log("Added a note to a safety disclosure record",x.athleteId);save();render();toast("Follow-up note added.")},
 nSet(k,o){db.notifs=db.notifs||{};db.notifs[k]=Object.assign({date:today()},o)},
 nOpen(k){const x=buildNotifs().find(q=>q.key===k);if(!x){render();return}const n=nState(k);if(!n)A.nSet(k,{nst:"read"});save();
  if(x.a&&ath(x.a))A.go("athlete",x.a,x.tab||"overview");else A.go(x.view||"settings")},
 nSnooze(k,n){undoable("Snooze a notification",()=>A.nSet(k,{nst:"snooze",until:addDays(today(),n)}),"Snoozed until "+fmt(addDays(today(),n))+".");nGC()},
 nDismiss(k){undoable("Dismiss a notification",()=>A.nSet(k,{nst:"done"}),"Dismissed.")},
 nRestore(k){undoable("Restore a notification",()=>{delete db.notifs[k]},"Restored.")},
 nReadAll(){buildNotifs().forEach(x=>{if(!nState(x.key))A.nSet(x.key,{nst:"read"})});save();render();toast("Marked all as read.")},
 nFilter(v){S.nf=v;render()},
 per(tile,k){if(!PER_KEYS[tile]||!PERS.some(q=>q[0]===k))return;try{localStorage.setItem(PER_KEYS[tile],k)}catch(e){}S.po=0;render()},
 perGo(n){S.po=Math.max(0,(S.po||0)+n);render()},
 async alOn(){if(!alSup()){toast("This browser cannot show pop-ups.");render();return}
  let p=Notification.permission;if(p==="default"){try{p=await Notification.requestPermission()}catch(e){p="denied"}}
  if(p!=="granted"){render();toast("Pop-ups were not allowed, so nothing was turned on.");return}
  alSet({on:true});alSeed();log("Turned on pop-up alerts on this device");render();A.alTest()},
 async alOff(){if(alCfg().bg)await wpOffSafe();alSet({on:false,bg:false});alClear(true);log("Turned off pop-up alerts on this device");render();toast("Pop-ups are off on this device.")},
 alSave(e){e.preventDefault();const f=new FormData(e.target),t=v=>TIME_RE.test(v||"")?v:"";alSet({morning:t(f.get("morning")),eve:t(f.get("eve")),pend:t(f.get("pend")),lead:+f.get("lead"),names:f.has("names")});alSeed();log("Changed pop-up alert settings");wpSync(true);render();toast("Pop-up settings saved.")},
 async wpOn(){if(!wpSup()||!USER||!VAULT){toast("Reminders when closed need this browser to support push and you to be signed in and unlocked.");return}
  if(alPerm()!=="granted"){toast("Turn on pop-ups first.");return}
  try{await wpSub(true)}catch(e){render();toast(e&&e.message==="not_ready"?"Reminders when closed are not ready yet. Try again in a minute.":"This browser could not set up reminders when closed. Nothing was changed.");return}
  alSet({bg:true});const ok=await wpSync(true);
  if(!ok){alSet({bg:false});await wpOffSafe();render();toast("Could not reach the reminder service. Nothing was changed. Check your connection and try again.");return}
  log("Turned on reminders when SPPS is closed on this device");render();toast("Reminders will now arrive even when SPPS is closed. To check, tap Send a closed-app test, then close SPPS.")},
 async wpOff(){await wpOffSafe();alSet({bg:false});log("Turned off reminders when SPPS is closed on this device");render();toast("Reminders when closed are off. The list on the server was deleted.")},
 async wpTest(){const t={key:"test:"+Date.now(),at:Date.now()+20000,grace:600,title:"SPPS closed-app test",body:"If you can see this with SPPS closed, reminders work.",go:"home"},ok=await wpSync(true,[t]);
  toast(ok?"A test reminder will arrive in about a minute. Close SPPS now to check it reaches you when closed.":"Could not schedule the test. Check your connection and try again.")},
 alTest(){return alShow({key:"test:"+Date.now(),title:"SPPS test pop-up",body:"If you can see this, pop-ups work on this device.",go:"home"})},
 saveNotifPrefs(e){e.preventDefault();const f=new FormData(e.target);db.settings.notif={};NOTIF_CATS.forEach(([k])=>{db.settings.notif[k]=f.has(k)});log("Changed notification choices");save();render();toast("Notification choices saved.")},
 showAthlete(){S.ath=true;S.athAll=false;render();window.scrollTo(0,0)},
 hideAthlete(){S.ath=false;render();window.scrollTo(0,0)},
 readNote(id,on){const s=db.sessions.find(x=>x.id===id);if(!s||!s.athleteNote)return;undoable(on?"Mark note as read":"Remove read mark",()=>{s.readOn=on?today():"";log(on?"Athlete read their note":"Removed the read mark on a note",s.athleteId)},on?"Marked as read by the athlete.":"Read mark removed.")},
 printAthlete(){const a=ath(S.id);log("Printed the athlete screen",S.id);printAs("SPPS athlete copy "+(a?repName(a):"")+" "+today())},
 openShare(id){S.edit="sheet:"+id;S.copy=false;render()},
 athleteCopy(on){S.copy=!!on;render();window.scrollTo(0,0)},
 print(){const a=ath(S.id);printAs("SPPS summary "+(a?repName(a):"")+" "+today())},
 /* ---- questionnaires */
 /* ---- questionnaire layouts and results */
 tbOpen(id){const tl=id?db.tools.find(x=>x.id===id):null;S.re=null;S.tb={id:id||null,name:tl?tl.name:"",note:tl?tl.note||"":"",factors:tl?tl.factors.map(x=>({...x})):[blankFactor(),blankFactor(),blankFactor()]};render();setTimeout(()=>{const i=$("tbn");i&&i.focus()},0)},
 tbClose(){S.tb=null;render()},
 tbSync(form){const fd=new FormData(form);S.tb.name=fd.get("tname")||"";S.tb.note=fd.get("tnote")||"";S.tb.factors=S.tb.factors.map((x,i)=>({name:fd.get("fn"+i)||"",level:fd.get("fl"+i)||"sub",type:fd.get("ft"+i)||"raw",dir:fd.get("fd"+i)||"higher"}))},
 tbAdd(){A.tbSync($("tbform"));S.tb.factors.push(blankFactor());render();setTimeout(()=>{const i=document.querySelector(`input[name=fn${S.tb.factors.length-1}]`);i&&i.focus()},0)},
 tbDel(i){A.tbSync($("tbform"));S.tb.factors.splice(i,1);if(!S.tb.factors.length)S.tb.factors.push(blankFactor());render()},
 tbStarter(sel){const k=sel.value;if(!k)return;A.tbSync($("tbform"));const used=S.tb.factors.some(x=>x.name.trim());if(used&&!confirm("Replace the factors you have entered with this layout?")){sel.value="";return}
  const [nm,fs]=STARTERS[k];if(!S.tb.name.trim())S.tb.name=nm;S.tb.factors=fs.map(([name,level,type,dir])=>({name,level,type,dir}));render()},
 tbSave(e){e.preventDefault();A.tbSync(e.target);const name=S.tb.name.trim(),fs=S.tb.factors.filter(x=>x.name.trim()).map(x=>({...x,name:x.name.trim()}));
  if(!name){toast("Give the questionnaire a name.");$("tbn").focus();return}if(!fs.length){toast("Add at least one factor.");return}
  const names=fs.map(x=>x.name.toLowerCase());if(new Set(names).size!==names.length){toast("Two factors have the same name.");return}
  let tl=S.tb.id&&db.tools.find(x=>x.id===S.tb.id);if(tl){tl.name=name;tl.note=S.tb.note.trim();tl.factors=fs}else{tl={id:uid(),name,note:S.tb.note.trim(),factors:fs};db.tools.push(tl)}
  log((S.tb.id?"Edited":"Created")+" questionnaire layout: "+name);S.tb=null;S.re={toolId:tl.id};render();toast("Layout saved. You can now add "+name+" results.")},
 tbDelete(){const tl=db.tools.find(x=>x.id===S.tb.id);if(!tl)return;undoable("Delete questionnaire layout",()=>{db.tools=db.tools.filter(x=>x.id!==tl.id);S.tb=null;log("Deleted questionnaire layout: "+tl.name)},"Layout deleted. Results already saved are kept.")},
 reOpen(id){S.tb=null;S.re={toolId:id};render();setTimeout(()=>{const i=document.querySelector("#reform input[name^=v]");i&&i.focus()},0)},
 reClose(){S.re=null;render()},
 reHint(e){const el=e.target;if(!el.name)return;const m=el.name.match(/^[vt](\d+)$/);if(!m)return;const i=m[1],form=el.form;const v=form.querySelector(`input[name=v${i}]`).value,ty=form.querySelector(`select[name=t${i}]`).value,h=$("h"+i);if(h)h.innerHTML=v===""?"":scoreHint(ty,+v)},
 saveResult(e){e.preventDefault();const tl=db.tools.find(x=>x.id===S.re.toolId),fd=new FormData(e.target),vals=[];
  for(let i=0;i<tl.factors.length;i++){const raw=(fd.get("v"+i)||"").trim();if(raw==="")continue;const v=+raw,ty=fd.get("t"+i)||tl.factors[i].type,st=STYPES[ty];
   if(isNaN(v)){toast(tl.factors[i].name+": enter a number.");return}
   if(st.min!=null&&(v<st.min||v>st.max)){toast(tl.factors[i].name+": a "+st.l+" is normally between "+st.min+" and "+st.max+".");e.target.querySelector(`input[name=v${i}]`).focus();return}
   vals.push({name:tl.factors[i].name,level:tl.factors[i].level,type:ty,dir:tl.factors[i].dir,value:v})}
  if(!vals.length){toast("Enter at least one score.");return}
  const date=fd.get("date")||today(),compId=fd.get("comp")||"",rid=uid();
  db.results.push({id:rid,athleteId:S.id,toolId:tl.id,tool:tl.name,date,compId,note:(fd.get("note")||"").trim(),values:vals});
  vals.forEach(x=>{const inst=instName(tl.name,x.name,x.type);const has=asmt(S.id).some(a=>a.instrument===inst);db.assessments.push({id:uid(),athleteId:S.id,date,instrument:inst,mid:measureId(inst),score:x.value,dir:x.dir,stype:x.type,baseline:!has,resultId:rid,compId})});
  log(tl.name+" results added",S.id);S.re=null;render();toast(`${tl.name} saved. ${vals.length} score${vals.length===1?"":"s"} added to Progress.`)},
 delResult(id){const r=db.results.find(x=>x.id===id);undoable("Delete "+r.tool+" results",()=>{db.results=db.results.filter(x=>x.id!==id);db.assessments=db.assessments.filter(x=>x.resultId!==id);log("Deleted "+r.tool+" results",r.athleteId)},r.tool+" results deleted")},
 /* ---- competitions */
 addComp(e){e.preventDefault();const f=new FormData(e.target);const c={id:uid(),athleteId:S.id,name:(f.get("cname")||"").trim(),date:f.get("cdate"),end:f.get("cend")||"",priority:f.get("prio")||"B",plan:null,review:null};
  if(!c.name||!c.date){toast("Add a name and the first day.");return}
  if(c.end&&c.end<c.date){toast("The last day can't be before the first day.");return}if(c.end===c.date)c.end="";
  db.comps.push(c);log("Added competition",S.id);render();toast(c.name+" added, "+cStat(c)+".")},
 saveDates(e){e.preventDefault();const c=db.comps.find(x=>x.id===S.cp.id),f=new FormData(e.target),nm=(f.get("cname")||"").trim(),d=f.get("cdate"),en=f.get("cend")||"";
  if(!nm||!d){toast("Add a name and the first day.");return}if(en&&en<d){toast("The last day can't be before the first day.");return}
  c.name=nm;c.date=d;c.end=en===d?"":en;log("Edited competition dates",c.athleteId);S.cp=null;render();toast("Competition updated.")},
 compForm(id,mode){S.cp={id,mode};render();setTimeout(()=>{const el=document.querySelector("#cpform input:not([type=radio]),#cpform textarea");el&&el.focus()},0)},
 closeCompForm(){S.cp=null;render()},
 savePlan(e){e.preventDefault();const c=db.comps.find(x=>x.id===S.cp.id),f=new FormData(e.target);
  c.plan={date:today(),focus:(f.get("focus")||"").trim(),routine:(f.get("routine")||"").trim(),ifs:[[f.get("if1"),f.get("then1")],[f.get("if2"),f.get("then2")]].filter(x=>(x[0]||"").trim()&&(x[1]||"").trim()).map(x=>({if:x[0].trim(),then:x[1].trim()})),readiness:f.get("ready")?+f.get("ready"):null};
  log("Saved pre-competition plan",c.athleteId);S.cp=null;render();toast("Plan saved for "+c.name+".")},
 saveReview(e){e.preventDefault();const c=db.comps.find(x=>x.id===S.cp.id),f=new FormData(e.target);
  c.review={date:today(),rating:f.get("rating")?+f.get("rating"):null,well:(f.get("well")||"").trim(),adjust:(f.get("adjust")||"").trim()};
  log("Saved post-competition review",c.athleteId);S.cp=null;render();toast("Review saved. It will be there when you plan the next one.")},
 delComp(id){const c=db.comps.find(x=>x.id===id);undoable("Delete competition",()=>{db.comps=db.comps.filter(x=>x.id!==id);db.results.forEach(r=>{if(r.compId===id)r.compId=""});log("Deleted competition",c.athleteId)},c.name+" deleted")},
 /* ---- backups */
 /* Backups are encrypted files only. Restoring is two steps: open the file with its passcode and look at what is in it, then replace. */
 async restorePick(inp){const fl=inp.files&&inp.files[0];if(!fl)return;S.restore=null;
  const bad=m=>{toast(m);inp.value="";render()};
  if(fl.size>60*1024*1024)return bad("That file is too large to be an SPPS backup.");
  let o;try{o=JSON.parse(await fl.text())}catch(err){return bad("That file is not an SPPS backup.")}
  if(o&&o.enc&&o.ct&&o.salt&&o.iv)S.restore={env:o,name:fl.name,step:"open",exported:o.exported||""};
  else if(o&&Array.isArray(o.athletes))return bad("That backup is not encrypted, so SPPS will not open it. Backups made by SPPS are always encrypted.");
  else return bad("That file is not an SPPS backup.");
  inp.value="";render()},
 cancelRestore(){S.restore=null;render()},
 async restoreGo(e){e.preventDefault();const Rs=S.restore;if(!Rs||Rs.step!=="open")return;const btn=e.target.querySelector("button:not(.rv)");btn.disabled=true;
  let obj;try{obj=await openEnv(Rs.env,await deriveKey($("rp").value,Rs.env.salt))}catch(err){btn.disabled=false;toast("Wrong passcode for this backup.");return}
  let next;try{next=hydrate(obj)}catch(err){btn.disabled=false;toast(err&&err.code==="newer"?NEWER_MSG:"That backup could not be read.");return}
  const was=Number(obj&&obj.schema)||1;
  S.restore={...Rs,step:"preview",db:next,old:was<SCHEMA,prev:{athletes:next.athletes.length,sessions:next.sessions.length,scores:next.assessments.length,measures:new Set(next.assessments.map(a=>a.mid)).size,comps:next.comps.length}};render()},
 restoreApply(){const Rs=S.restore;if(!Rs||Rs.step!=="preview")return;db=Rs.db;S.restore=null;log("Restored backup "+Rs.name);render();toast("Backup restored: "+db.athletes.length+" athlete record"+(db.athletes.length===1?"":"s")+". Look through Home to check everything is there.")},
 async checkCurrent(){const c=$("cp"),v=c?c.value:"";await saveQ;try{await openEnv(readRaw(),await deriveKey(v,vaultSalt));return true}catch(err){toast("The current passcode is not correct.");return false}},
 delAthlete(){const a=ath(S.id);const t=prompt("This permanently deletes "+a.name+" and everything recorded about them, including any safety disclosure records. Type the athlete's name to confirm.");if(t===null)return;if(t.trim()!==a.name.trim()){toast("Name did not match. Nothing deleted.");return}
  db.sessions=db.sessions.filter(x=>x.athleteId!==a.id);db.appts=(db.appts||[]).filter(x=>x.athleteId!==a.id);db.assessments=db.assessments.filter(x=>x.athleteId!==a.id);db.shares=db.shares.filter(x=>x.athleteId!==a.id);db.disclosures=(db.disclosures||[]).filter(x=>x.athleteId!==a.id);db.comps=db.comps.filter(x=>x.athleteId!==a.id);db.results=db.results.filter(x=>x.athleteId!==a.id);db.assessments=db.assessments.filter(x=>x.athleteId!==a.id);delete db.drafts[a.id];db.athletes=db.athletes.filter(x=>x.id!==a.id);if(db.settings.lastAthlete===a.id)db.settings.lastAthlete="";log("Deleted athlete record: "+a.name);A.go("athletes");toast("Athlete record deleted")},
 async exportAll(){db.settings.lastBackup=today();log("Downloaded encrypted backup");await saveQ;const env=readRaw();if(!env||!VAULT){toast("Nothing to back up yet.");return}
  /* prove the file works before handing it over: open the exact bytes with the current passcode key and compare */
  const data=JSON.stringify({...env,kind:"spps-backup",app:APP_VERSION,schema:db.schema,exported:stampNow()});
  try{const o=await openEnv(JSON.parse(data),VAULT);if(!o||!Array.isArray(o.athletes)||o.athletes.length!==db.athletes.length||(o.sessions||[]).length!==db.sessions.length)throw 0}
  catch(err){toast("Could not make a backup that opens correctly, so nothing was downloaded. Try again.");return}
  const blob=new Blob([data],{type:"application/json"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="spps-backup-encrypted-"+today()+".json";a.click();render();toast("Backup downloaded and checked. Keep the file somewhere safe, away from this device, and make the next one in about a month. It opens only with your passcode.")},
 saveSettings(e){e.preventDefault();const f=new FormData(e.target);Object.assign(db.settings,{practitioner:f.get("practitioner").trim(),staleDays:+f.get("staleDays")||21,moodLow:+f.get("moodLow")||2,changePct:+f.get("changePct")||10,autoLock:+f.get("autoLock")||0,sessionLen:[30,45,60,90].includes(+f.get("sessionLen"))?+f.get("sessionLen"):60,checkDays:[1,3,5,7].includes(+f.get("checkDays"))?+f.get("checkDays"):3 });A.setTheme(f.get("theme"),false);log("Changed settings");render();toast("Settings saved")},
 setTheme(p,animate=true){try{localStorage.setItem(THEME_KEY,p)}catch(e){}db.settings.theme=p;save();applyTheme(animate);const s=document.querySelector("select[name=theme]");if(s)s.value=p},
 async install(){if(!installEvt)return;installEvt.prompt();try{await installEvt.userChoice}catch(e){}installEvt=null;render()},
 toggleTheme(){A.setTheme(resolvedTheme()==="dark"?"light":"dark")},
 flamingo(){if(resolvedTheme()==="pink"){let b=null;try{b=localStorage.getItem(THEME_BACK)}catch(e){}A.setTheme(b==="dark"||b==="system"?b:"light")}else{try{localStorage.setItem(THEME_BACK,themePref())}catch(e){}A.setTheme("pink")}},
 async setPass(e){e.preventDefault();const np=$("np").value,np2=$("np2").value;if(np.length<8){toast("Use at least 8 characters.");return}if(np!==np2){toast("The two passcodes do not match.");return}
  if(!(await A.checkCurrent()))return;const btn=e.target.querySelector("button:not(.rv)");btn.disabled=true;
  vaultSalt=rnd(16);VAULT=await deriveKey(np,vaultSalt);log("Changed records passcode");await saveQ;render();
  toast("Passcode changed and records re-encrypted. Use the new passcode on your other devices.")},
 cal(n){const c=S.cal||{y:new Date().getFullYear(),m:new Date().getMonth()};let m=c.m+n,y=c.y;if(m<0){m=11;y--}if(m>11){m=0;y++}S.cal={y,m};S.calDay=null;render()},
 calDay(d){S.calDay=S.calDay===d?null:d;render()},
 showAll(){S.showAll=!S.showAll;render()},
 toggleAdd(){S.addOpen=!S.addOpen;render();if(S.addOpen)setTimeout(()=>{const i=document.querySelector('input[name=name]');i&&i.focus()},0)},
 search(v){const o=$("sr");if(!o)return;v=v.trim().toLowerCase();if(!v){o.innerHTML="";return}const r=db.athletes.filter(a=>(a.name+" "+a.sport+" "+a.level+" "+(a.organisation||"")).toLowerCase().includes(v)).slice(0,6);
  o.innerHTML=r.length?r.map(a=>`<button data-onclick="A.go('athlete','${a.id}')">${av(a.name)}<span><b>${esc(a.name)}</b><br><span class="mute small">${esc(a.sport)}</span></span></button>`).join(""):'<div class="mute small" style="padding:8px 10px">No athlete matches.</div>'},
};
function finishUnlock(){S.lockNote="";S.unlocked=true;S.vaultState="open";PENDING=null;lastAct=Date.now();applyTheme();persistStorage();
  if(!readCache())save();if(GOAFTER){S.view=GOAFTER;S.id=null;S.tab="overview";GOAFTER=null}render();setTimeout(()=>pull(true),1500);setTimeout(alTick,2500)}
/* ================= Views ================= */
function shell(content){const v=S.view;const nc=(()=>{try{return notifCount()}catch(e){return 0}})(),nb=(k,l,i,b)=>`<button class="nb ${v===k||(k==="athletes"&&v==="athlete")?"on":""}" data-onclick="A.go('${k}')" aria-label="${l}${b?", "+b+" new":""}">${ic(i)}<span>${l}</span>${b?`<em class="nbadge">${b>99?"99+":b}</em>`:""}</button>`;
 const p=db.settings.practitioner;
 return `<div class="app${S.ath&&S.view==="athlete"?" ath":""}"><nav class="side noprint" aria-label="Main"><a class="brand" href="#" data-onclick="A.go('home');return false" aria-label="SPPS home"><img src="${LOGO}" alt="SPPS – Sport Psychology Practitioner Suite"></a>${nb("home","Today","home")}${nb("athletes","Athletes","users")}${nb("notifs","Notifications","bell",nc)}${nb("privacy","Privacy & access","shield")}<div class="sp"></div>${nb("settings","Settings","gear")}<button class="nb lockb" data-onclick="A.lock()">${ic("lock")}<span>Lock</span></button></nav>
 <div class="main"><img class="mlogo noprint" src="${LOGO}" alt="SPPS"><div class="top noprint"><div class="search">${ic("search")}<input type="search" placeholder="Find an athlete…" aria-label="Find an athlete" data-oninput="A.search(this.value)" autocomplete="off"><div class="sr" id="sr"></div></div><div class="sp"></div>${syncPill()}${themeBtn()}<div class="me"><div><b>${esc(p||"Practitioner")}</b><span>${esc(USER?USER.email:"")}</span></div>${av(p||"P")}</div></div>${conflictBar()}${content}</div></div>`}
function syncPill(){const s=SYNC.state,l={saved:"Saved to your account",saving:"Saving…",offline:"Offline · will sync",error:"Not synced yet",conflict:"Needs your choice"}[s]||"Saved";
  return `<span class="syncp ${s}" id="syncp" role="status" title="${l}${SYNC.at?" · "+SYNC.at.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}):""}"><i></i><span>${l}</span></span>`}
function conflictBar(){if(!CONFLICT)return"";const r=CONFLICT.remote;
  return `<div class="cbar noprint" role="alert"><b>Your records were also changed on your ${esc(r.updated_by_device||"other device")} (${new Date(r.updated_at).toLocaleString()}).</b><p class="small" style="margin:0 0 10px">Choose which version to keep. Nothing is uploaded until you choose.</p><div class="row"><button class="b sm" data-onclick="A.useTheirs()">Use the other version</button><button class="b sm sec" data-onclick="A.keepMine()">Keep this device's version</button><button class="b sm sec" data-onclick="A.exportMine()">Download this device's version first</button></div></div>`}
/* Mondays and the first of the month are natural moments to look ahead; the card shows only then */
const freshKind=d=>{const x=new Date(d+"T00:00:00");return x.getDate()===1?"month":x.getDay()===1?"week":""};
function weekCard(t,kind){
  const apps=apLive().filter(q=>!apWaiting(q)&&q.date>=t&&days(t,q.date)<=6).sort(apSort),aw=apLive().filter(apWaiting).sort(apSort),nrb=needsRebook(),
   cps=db.comps.filter(c=>ath(c.athleteId)&&cEnd(c)>=t&&days(t,c.date)<=6).sort((x,y)=>x.date.localeCompare(y.date)),
   gone=db.athletes.filter(a=>{const l=lastSession(a.id);return !l||days(l.date,t)>=14}).length,urg=db.athletes.filter(a=>attention(a).some(q=>q.lvl==="bad")).length,
   pm=new Date(t+"T00:00:00");pm.setDate(1);pm.setMonth(pm.getMonth()-1);const pk=iso(pm).slice(0,7),last=db.sessions.filter(x=>x.date.startsWith(pk)).length;
  const lk=(id,txt)=>`<a href="#" data-onclick="A.go('athlete','${id}','appts');return false">${esc(txt)}</a>`,more=(arr,n)=>arr.length>n?`<div class="small mute">and ${arr.length-n} more</div>`:"";
  return `<div class="card wa" style="border-color:var(--acc)"><div class="hd"><h2>${kind==="month"?"A new month: the week ahead":"Week ahead"}</h2><span style="flex:1"></span><button class="b sm sec" data-onclick="A.waHide()">Hide for today</button></div>
   ${kind==="month"?`<p class="small mute" style="margin:0 0 6px">Last month you logged ${last} session${last===1?"":"s"}.</p>`:""}
   <h3 style="margin:6px 0 2px">Coming up (${apps.length})</h3>${apps.length?apps.slice(0,6).map(q=>`<div class="small">${esc(fmtST(q.date,q.apTime))} · ${lk(q.athleteId,(ath(q.athleteId)||{}).name||"")}</div>`).join("")+more(apps,6):'<div class="small mute">Nothing booked in the next 7 days.</div>'}
   ${aw.length?`<h3 style="margin:10px 0 2px">Add an outcome (${aw.length})</h3>${aw.slice(0,4).map(q=>`<div class="small">${esc(fmtST(q.date,q.apTime))} · ${lk(q.athleteId,(ath(q.athleteId)||{}).name||"")}</div>`).join("")}${more(aw,4)}`:""}
   ${nrb.length?`<h3 style="margin:10px 0 2px">To rebook (${nrb.length})</h3>${nrb.slice(0,4).map(n=>`<div class="small">${lk(n.a.id,n.a.name)} · ${n.last.st==="noshow"?"did not attend":"cancelled"} ${esc(fmtS(n.last.date))}</div>`).join("")}${more(nrb,4)}`:""}
   ${cps.length?`<h3 style="margin:10px 0 2px">Competitions (${cps.length})</h3>${cps.slice(0,4).map(c=>`<div class="small">${esc(fmtR(c))} · <a href="#" data-onclick="A.go('athlete','${c.athleteId}','comps');return false">${esc(ath(c.athleteId).name)}: ${esc(c.name)}</a></div>`).join("")}${more(cps,4)}`:""}
   <p class="small mute" style="margin:12px 0 0">${gone} athlete${gone===1?"":"s"} not seen in 14 days or more${urg?` · <span class="tag bad">${urg} urgent flag${urg===1?"":"s"}</span>`:""}</p></div>`}
function vHome(){
  const t=today();const rows=db.athletes.map(a=>({a,r:attention(a)}));
  const need=rows.filter(x=>x.r.some(q=>q.lvl!=="info")).sort((x,y)=>score(y.r)-score(x.r));
  const setup=rows.filter(x=>!x.r.some(q=>q.lvl!=="info")&&x.r.length);
  const aw=apLive().filter(apWaiting).sort(apSort),tod=apLive().filter(q=>q.date===t&&!apWaiting(q)).sort(apSort),nxt=apLive().filter(q=>q.date>t&&days(t,q.date)<=7).sort(apSort),nrb=needsRebook(),dueN=aw.length+tod.length+nxt.length,chk=+db.settings.checkDays||3;
  const w0=ws(t),thisWeek=db.sessions.filter(s=>s.date>=w0&&s.date<addDays(w0,7));
  const mon=t.slice(0,7),monthS=db.sessions.filter(s=>s.date.startsWith(mon)).length;
  const urgent=need.filter(x=>x.r.some(q=>q.lvl==="bad")).length;
  const hour=new Date().getHours(),greet=hour<12?"Good morning":hour<17?"Good afternoon":"Good evening";
  if(!db.athletes.length){const steps=[["Create your account and records passcode",true,"",""],["Add your name, shown on coach summaries",!!db.settings.practitioner,"A.go('settings')","Open Settings"],["Install SPPS on this device",standalone(),"A.go('settings')","How to install"],["Add your first athlete",false,"A.go('athletes');A.toggleAdd()","Add athlete"],["Download your first backup",!!db.settings.lastBackup,"A.exportAll()","Back up"]];const done=steps.filter(x=>x[1]).length;
   return `<h1>${greet}${db.settings.practitioner?", "+esc(db.settings.practitioner.split(" ")[0]):""}</h1><p class="sub">Welcome to SPPS. Your records are encrypted on this device before they are saved to your account.</p>
   <div class="card" style="max-width:720px"><div class="hd"><h2>Get set up</h2><span style="flex:1"></span><span class="tag ${done?"ok":""}">${done} of ${steps.length} done</span></div><div class="meter"><i style="width:${Math.max(6,done/steps.length*100)}%"></i></div>
   <ul class="ck" style="margin-top:6px">${steps.map(([l,ok,on,b],i)=>`<li class="${ok?"y":""}" style="justify-content:space-between;flex-wrap:wrap;gap:8px 12px;padding:10px 0;border-bottom:1px solid var(--line)"><span style="display:flex;gap:10px;align-items:center;flex:1 1 200px"><i>${ok?"✓":i+1}</i>${l}</span>${ok?'<span class="small mute">Done</span>':`<button class="b sm ${i===steps.findIndex(s=>!s[1])?"":"sec"}" data-onclick="${on}">${b}</button>`}</li>`).join("")}</ul>
   <p class="small mute" style="margin:12px 0 0">Sign in on any device with your email, then unlock with the same records passcode. Keep an occasional backup as well.</p></div>`}
  /* stat cards */
  const ill={a:'<circle cx="40" cy="36" r="18"/><path d="M8 92c4-22 16-32 32-32s28 10 32 32z"/>',b:'<path d="M20 90V12h52l-10 18 10 18H20z"/>',c:'<rect x="10" y="18" width="76" height="70" rx="10"/><rect x="10" y="18" width="76" height="20"/>',d:'<path d="M48 8l10 26h28L64 50l8 28-24-16-24 16 8-28L10 34h28z"/>'};
  const st=(cls,k,v,link,on,svg)=>`<button class="stat ${cls}" data-onclick="${on}"><div class="k">${k}</div><div class="v">${v}</div><span class="lk">${link}</span><svg class="ill" viewBox="0 0 96 96" fill="currentColor">${svg}</svg></button>`;
  /* a fresh start: Mondays and the first of the month */
  const fk=freshKind(t);
  /* continue where you left off */
  const drafts=Object.keys(db.drafts).map(id=>({a:ath(id),d:db.drafts[id]})).filter(x=>x.a);
  const la=ath(db.settings.lastAthlete);
  /* activity views */
  const perA=perNow("a"),perS=perNow("s"),po=S.po||0,AS=actSeries(perA);
  const shown=S.showAll?need:need.slice(0,5);
  const sh=[["Coach summary allowed",db.athletes.filter(a=>a.consent&&a.consent.recorded&&a.consent.coach).length,"var(--g)"],["Not shared",db.athletes.filter(a=>a.consent&&a.consent.recorded&&!a.consent.coach).length,"var(--bl)"],["Not recorded",db.athletes.filter(a=>!a.consent||!a.consent.recorded).length,"var(--pk)"]];
  const comp=db.athletes.map(complete);const stepNames=comp[0].st.map(x=>x[0]).slice(1);
  const radar=db.comps.filter(c=>cLive(c,t)&&days(t,c.date)<=21&&ath(c.athleteId)).sort((x,y)=>x.date.localeCompare(y.date));const comp7=radar.filter(c=>days(t,c.date)<=7).length;
  const lb=db.settings.lastBackup,lbAge=lb?days(lb,t):null;
  return `<h1>${greet}${db.settings.practitioner?", "+esc(db.settings.practitioner.split(" ")[0]):""}</h1><p class="sub">${fmtS(t)} · ${db.athletes.length} athlete record${db.athletes.length===1?"":"s"} · end-to-end encrypted</p>
  <div class="dash"><div class="stack">
  ${fk&&S.waHide!==t?weekCard(t,fk):""}
  <div class="statw"><div class="stats">${st("s1","Active athletes",db.athletes.length,"View all athletes","A.go('athletes')",ill.a)}${st("s2","Need attention",need.length,urgent?urgent+" urgent":"See list below","A.scrollTo('needs')",ill.b)}${st("s3","Appointments this week",dueN,"See appointments","A.scrollTo('dues')",ill.c)}${st("s4","Sessions this month",monthS,thisWeek.length+" this week","",ill.d)}</div></div>
  <div class="g2"><div class="card"><div class="hd"><h2>Activity</h2><span style="flex:1"></span>${perSeg(perA,"a")}</div><p class="small mute" style="margin:0 0 6px">${esc(AS.range)}</p><div class="chart">${lineChart(AS)}</div><div class="legend"><span><i></i>Sessions</span><span><i class="d"></i>Next steps agreed</span><span style="flex:1"></span><span>${nS(AS.a.reduce((s,v)=>s+v,0))} · ${AS.b.reduce((s,v)=>s+v,0)} next step${AS.b.reduce((s,v)=>s+v,0)===1?"":"s"}</span></div></div>
  ${calCard()}</div>
  <div class="card" id="needs"><div class="hd"><h2>Needs attention (${need.length})</h2></div>
   ${need.length?`<div class="list">${shown.map((x,i)=>{const bad=x.r.some(q=>q.lvl==="bad");return `<div class="it ${i===0&&bad?"hot":""}">${av(x.a.name)}<div class="tx"><b>${esc(x.a.name)}</b><span class="mute small">${esc(x.a.sport)}</span><div>${x.r.filter(q=>q.lvl!=="info").map(q=>`<span class="tag ${q.lvl==="bad"?"bad":"warn"}">${q.lvl==="bad"?"Urgent · ":"Note · "}${esc(q.txt)}</span>`).join("")}</div></div><button class="go" data-onclick="A.go('athlete','${x.a.id}')" aria-label="Open ${esc(x.a.name)}">${ic("arrow")}</button></div>`}).join("")}</div>${need.length>5?`<button class="b sec sm" data-onclick="A.showAll()">${S.showAll?"Show top 5":"Show all "+need.length}</button>`:""}`
   :`<div class="caught">${ic("check",'style="color:var(--ok)"')}<div><b>All caught up.</b><p class="mute small" style="margin:0">Nobody flagged. Flags come from next steps still waiting, long gaps, low mood ratings and scores worse than baseline.</p></div></div>`}
   ${setup.length?`<h3>Record setup <span class="mute small">(not alerts)</span></h3>${setup.map(x=>`<span class="tag">${esc(x.a.name)}: ${x.r.map(q=>esc(q.txt)).join(" · ")}</span>`).join("")}`:""}</div>
  <div class="card" id="dues"><div class="hd"><h2>Appointments</h2><span style="flex:1"></span><button class="b sm" data-onclick="A.apBook('')">Book</button></div>
   ${aw.length?`<h3 style="margin:8px 0 0">Add an outcome (${aw.length})</h3>${aw.map(q=>apRow(q,{name:1})).join("")}`:""}
   <h3 style="margin:8px 0 0">Today · ${esc(fmtS(t))}</h3>${tod.length?tod.map(q=>apRow(q,{name:1})).join(""):'<div class="empty">Nothing booked today.</div>'}
   ${nxt.length?`<h3 style="margin:12px 0 0">Next 7 days (${nxt.length})</h3>${nxt.map(q=>apRow(q,{name:1})).join("")}`:""}
   ${nrb.length?`<h3 style="margin:12px 0 0">Needs rebooking (${nrb.length})</h3>${nrb.map(n=>`<div class="item"><div class="row"><b><a href="#" data-onclick="A.go('athlete','${n.a.id}','appts');return false">${esc(n.a.name)}</a></b><span class="tag">${n.last.st==="noshow"?"Did not attend":"Cancelled"} ${esc(fmtS(n.last.date))}</span><span class="tag ${n.days>=chk?"warn":""}">${n.days===0?"today":"day "+n.days}</span>${n.days>=chk?'<span class="tag warn">Check in</span>':""}<span style="flex:1"></span><button class="b sm" data-onclick="A.apBook('${n.a.id}')">Book appointment</button></div></div>`).join("")}<p class="fhint">Last appointment did not go ahead and nothing is booked after it. "Check in" appears after ${chk} day${chk===1?"":"s"} (Settings).</p>`:""}</div>
  </div>
  <aside class="rp stack">
   <div class="card"><div class="hd"><h2>Competition radar</h2><span style="flex:1"></span><span class="tag">Next 21 days</span></div>${radar.length?`<div class="list">${radar.map(c=>{const a=ath(c.athleteId),dd=days(t,c.date);return `<div class="it">${av(a.name)}<div class="tx"><b>${esc(c.name)}</b><span class="mute small">${esc(a.name)} · ${fmtR(c)}</span><div><span class="pri sm p${c.priority}" title="Priority ${c.priority}">${c.priority}</span><span class="tag ${dd<=7?"warn":""}">${cStat(c)}</span>${c.plan?'<span class="tag ok">Plan ready</span>':`<span class="tag ${dd<=7?(c.priority==="A"?"bad":"warn"):""}">No plan yet</span>`}</div></div><button class="go" data-onclick="A.go('athlete','${a.id}','comps')" aria-label="Open competitions for ${esc(a.name)}">${ic("arrow")}</button></div>`}).join("")}</div>`:`<div class="empty small">No competitions in the next three weeks. Add them from an athlete's Competitions tab.</div>`}</div>
   ${drafts.length||la?`<div class="card"><div class="hd"><h2>Continue where you left off</h2></div><div class="list">${drafts.map(x=>`<div class="it">${av(x.a.name)}<div class="tx"><b>${esc(x.a.name)}</b><span class="mute small">Unsaved session draft</span></div><button class="go" data-onclick="A.go('athlete','${x.a.id}','sessions')" aria-label="Resume draft for ${esc(x.a.name)}">${ic("arrow")}</button></div>`).join("")}${la&&!drafts.some(x=>x.a.id===la.id)?`<div class="it">${av(la.name)}<div class="tx"><b>${esc(la.name)}</b><span class="mute small">Last opened</span></div><button class="go" data-onclick="A.go('athlete','${la.id}')" aria-label="Open ${esc(la.name)}">${ic("arrow")}</button></div>`:""}</div></div>`:""}
   <div class="card">${barTile(perS,po)}</div>
   <div class="card"><div class="hd"><h2>Sharing status</h2></div><div class="row" style="flex-wrap:nowrap;gap:16px">${donut(sh)}<div class="small">${sh.map(([l,v,c])=>`<div style="margin:6px 0"><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${c};margin-right:6px"></i>${l}: <b>${v}</b></div>`).join("")}</div></div>
   <div style="border-top:1px solid var(--line);margin-top:12px;padding-top:8px"><div class="kv"><span>Session notes</span><b>${db.sessions.length}</b></div><div class="kv"><span>Assessment scores</span><b>${db.assessments.length}</b></div><div class="kv"><span>Summaries shared</span><b>${db.shares.length}</b></div><div class="kv"><span>Open next steps</span><b>${db.sessions.filter(s=>s.nextStep&&!s.done).length}</b></div></div></div>
   <div class="card"><div class="hd"><h2>Data safety</h2></div><div class="kv"><span>Encryption</span><span class="tag ok">On</span></div><div class="kv"><span>Last backup</span>${lb?`<span class="tag ${lbAge>30?"warn":"ok"}">${lbAge===0?"Today":lbAge+" day"+(lbAge===1?"":"s")+" ago"}</span>`:'<span class="tag warn">Never</span>'}</div><div class="row" style="margin-top:10px"><button class="b sm" data-onclick="A.exportAll()">Back up now</button></div></div>
   <div class="card"><div class="hd"><h2>Caseload record completeness</h2></div>${stepNames.map((n,i)=>{const v=Math.round(comp.filter(c=>c.st[i+1][1]).length/comp.length*100);return `<div class="small">${n}<span style="float:right" class="mute">${v}%</span></div><div class="meter"><i style="width:${v}%"></i></div>`}).join("")}</div>
  </aside></div>`;
}
function calCard(){const now=new Date();const c=S.cal||{y:now.getFullYear(),m:now.getMonth()};const first=new Date(c.y,c.m,1);const start=new Date(first);start.setDate(1-((first.getDay()+6)%7));const t=today();
  const sd=new Set(db.sessions.map(s=>s.date)),dd=new Set(apLive().map(q=>q.date)),cpd=new Set();db.comps.forEach(c=>{for(let i=0;i<cLen(c)&&i<60;i++)cpd.add(addDays(c.date,i))});let cells="";
  const cr=new Set();db.comps.forEach(c=>{if(cLen(c)>1)for(let i=0;i<cLen(c)&&i<60;i++)cr.add(addDays(c.date,i))});
  const wk=Math.ceil((((first.getDay()+6)%7)+new Date(c.y,c.m+1,0).getDate())/7)*7;for(let i=0;i<wk;i++){const x=new Date(start);x.setDate(start.getDate()+i);const d=iso(x),a=sd.has(d),b=dd.has(d),k=cpd.has(d);cells+=`<button class="${x.getMonth()!==c.m?"out ":""}${a||b||k?"has ":""}${cr.has(d)?"cr ":""}${d===t?"td ":""}${S.calDay===d?"sel":""}" data-onclick="A.calDay('${d}')" aria-label="${fmt(d)}${a?", session":""}${b?", appointment":""}${k?", competition":""}">${x.getDate()}${a||b||k?`<span class="dts">${a?'<b class="ds"></b>':""}${b?'<b class="dd"></b>':""}${k?'<b class="dc"></b>':""}</span>`:""}</button>`}
  let det="";if(S.calDay){const ss=db.sessions.filter(s=>s.date===S.calDay),du=apLive().filter(q=>q.date===S.calDay).sort(apSort),cc=db.comps.filter(c=>c.date<=S.calDay&&cEnd(c)>=S.calDay&&ath(c.athleteId));det=`<div style="border-top:1px solid var(--line);margin-top:10px;padding-top:8px" class="small"><b>${fmtS(S.calDay)}</b>${ss.map(s=>`<div>Session · <a href="#" data-onclick="A.go('athlete','${s.athleteId}','sessions');return false">${esc((ath(s.athleteId)||{}).name)}</a></div>`).join("")}${du.map(q=>`<div>Appointment${q.apTime?" · "+tmS(q.apTime):" · time to be fixed"} · <a href="#" data-onclick="A.go('athlete','${q.athleteId}','appts');return false">${esc((ath(q.athleteId)||{}).name)}</a></div>`).join("")}${cc.map(c=>`<div>Competition · <a href="#" data-onclick="A.go('athlete','${c.athleteId}','comps');return false">${esc(ath(c.athleteId).name)}: ${esc(c.name)}</a>${cLen(c)>1?` <span class="mute">(day ${days(c.date,S.calDay)+1} of ${cLen(c)})</span>`:""}</div>`).join("")}${!ss.length&&!du.length&&!cc.length?'<div class="mute">Nothing on this day.</div>':""}</div>`}
  return `<div class="card"><div class="hd" style="flex-wrap:nowrap"><h2>Calendar</h2><span style="flex:1"></span><button class="b sec sm" style="padding:0;width:34px" data-onclick="A.cal(-1)" aria-label="Previous month">‹</button><span class="small" style="min-width:72px;text-align:center;white-space:nowrap">${first.toLocaleDateString(undefined,{month:"short",year:"numeric"})}</span><button class="b sec sm" style="padding:0;width:34px" data-onclick="A.cal(1)" aria-label="Next month">›</button></div>
  <div class="cal">${["M","T","W","T","F","S","S"].map(d=>`<div class="dw">${d}</div>`).join("")}${cells}</div><div class="legend" style="margin-top:8px"><span><b class="lgd" style="background:var(--teal)"></b>Session</span><span><b class="lgd" style="background:var(--gold)"></b>Appointment</span><span><b class="lgd" style="background:var(--pink)"></b>Competition</span></div>${det}</div>`}
function vAthletes(){
  return `<div class="hd"><div><h1>Athletes</h1><p class="sub" style="margin:0">One private record per athlete.</p></div><span style="flex:1"></span><button class="b" data-onclick="A.toggleAdd()">${S.addOpen?"Close":"+ Add athlete"}</button></div>
  ${S.addOpen?`<div class="card" style="margin:14px 0"><h2>Add athlete</h2><form data-onsubmit="A.addAthlete(event)"><div class="f2"><div><label class="l">Name or code</label><input class="i" name="name" required></div><div><label class="l">Sport</label><input class="i" name="sport"></div><div><label class="l">Level</label><input class="i" name="level" placeholder="e.g. state, academy"></div><div><label class="l">Start date</label><input class="i" type="date" name="start" value="${today()}"></div></div><details class="more" style="margin-top:10px"><summary>More details: date of birth, organisation, experience, contact</summary><div style="margin-top:10px">${detailFields({},"n")}</div></details><p style="margin-top:14px"><button class="b">Create record</button></p></form></div>`:""}
  <div class="card" style="margin-top:14px">${db.athletes.length?`<div class="list">${db.athletes.map(a=>{const c=complete(a);const r=attention(a);const bad=r.some(q=>q.lvl==="bad");return `<div class="it">${av(a.name)}<div class="tx"><b>${esc(a.name)}</b><span class="mute small">${esc(a.sport)}${a.level?" · "+esc(a.level):""} · ${esc(a.uidc||"")} · ${sess(a.id).length} session${sess(a.id).length===1?"":"s"}</span><div>${a.consent&&a.consent.recorded?(a.consent.coach?'<span class="tag ok">Coach summary allowed</span>':'<span class="tag">Not shared</span>'):'<span class="tag warn">Sharing not recorded</span>'}${bad?'<span class="tag bad">Urgent flag</span>':""}</div></div>${ring(c.pct,46)}<button class="go" data-onclick="A.go('athlete','${a.id}')" aria-label="Open ${esc(a.name)}">${ic("arrow")}</button></div>`}).join("")}</div>`:'<div class="empty">No athletes yet.</div>'}</div>`;
}
function vAthlete(){
  const a=ath(S.id);if(!a){return vAthletes()}
  const tabs=[["overview","Overview"],["sessions","Sessions"],["appts","Appointments"],["comps","Competitions"],["assess","Assessments"],["progress","Progress"],["summary","Coach summary"],["record","Record & sharing rules"]];
  if(S.ath)return athScreen(a);
  const body=S.tab==="overview"?tOverview(a):S.tab==="sessions"?tSessions(a):S.tab==="appts"?tAppts(a):S.tab==="comps"?tComps(a):S.tab==="assess"?tAssess(a):S.tab==="progress"?tProgress(a):S.tab==="summary"?tSummary(a):tRecord(a);
  const c=complete(a);
  return `<div class="noprint"><a href="#" data-onclick="A.go('athletes');return false" class="small mute">← All athletes</a></div>
  <div class="card noprint" style="margin-top:10px"><div class="head">${av(a.name,1)}<div class="tx"><h1 style="margin:0">${esc(a.name)}</h1><p class="mute" style="margin:0"><span class="tag" title="Unique identification code, used on reports instead of the name unless the athlete has agreed">${esc(a.uidc||"")}</span> ${esc(a.sport)}${a.level?" · "+esc(a.level):""} ${ageOf(a)!=null?" · age "+ageOf(a):""}${a.organisation?" · "+esc(a.organisation):""} · started ${fmt(a.start)}</p><p style="margin:8px 0 0"><button class="b sm" data-onclick="A.showAthlete()">Athlete screen</button></p></div><div class="hc">${ring(c.pct,64)}<div class="small"><b>Record ${c.pct}% complete</b><br><span class="mute">${c.st.filter(x=>!x[1]).map(x=>x[0]).slice(0,2).join(", ")||"All setup steps done"}</span></div></div></div></div>
  <div class="ptabs noprint" role="tablist">${tabs.map(t=>`<button role="tab" aria-selected="${S.tab===t[0]}" class="${S.tab===t[0]?"on":""}" data-onclick="A.tab('${t[0]}')">${t[1]}</button>`).join("")}</div>${body}`;
}
const goalProg=a=>{const g=a.goals||[],dn=Array.isArray(a.goalsDone)?a.goalsDone:[],n=g.filter(x=>dn.includes(x)).length;return {total:g.length,done:n,pct:g.length?Math.round(n/g.length*100):0}};
/* ---- athlete overview: status, four tiles, goals, change since baseline, last session, next competition */
function ovRows(a){const out=[];Object.entries(seriesBy(a.id)).forEach(([n,li])=>{const ch=change(li);if(!ch)return;const dir=li[li.length-1].dir;
  const pct=ch.base.score?((ch.last.score-ch.base.score)/Math.abs(ch.base.score))*100:0;const good=dir==="lower"?-pct:dir==="none"?0:pct;
  const m=n.match(/^(.+?) · (.+)$/);out.push({grp:m?m[1]:"",name:(m?m[2]:n).replace(/ \(raw\)$/,""),base:ch.base.score,last:ch.last.score,good,pct,dir,n:ch.n,verdict:ch.verdict})});
  return out.sort((x,y)=>Math.abs(y.good)-Math.abs(x.good))}
function ovRow(r){const w=Math.min(50,Math.abs(r.good)/40*50),sign=r.pct>0?"+":"";
  return `<div class="o-cr"><div class="o-n">${esc(r.name)}<small>${dirTxt(r.dir)} · ${r.n} scores${r.n<3?" · provisional":""}</small></div><div class="o-dv" role="img" aria-label="${esc(r.verdict)}: ${sign}${Math.round(r.pct)}% from baseline">${r.good>0.5?`<i class="o-up" style="width:${w}%"></i>`:r.good<-0.5?`<i class="o-dn" style="width:${w}%"></i>`:""}</div><div class="o-val">${r.base} → <b>${r.last}</b><span class="o-p">${sign}${Math.round(r.pct)}%</span></div></div>`}
function ovChange(a,rows){if(!rows.length)return `<div class="card"><h2>Since baseline</h2><div class="o-empty">${asmt(a.id).length?"Baseline only so far. Add a later score to see change.":"No assessment scores yet."}</div><button class="b sm sec" data-onclick="A.tab('assess')">Add scores</button></div>`;
  const imp=rows.filter(r=>r.good>0.5).length,wor=rows.filter(r=>r.good<-0.5).length,std=rows.length-imp-wor,lim=5,shown=S.ovAllM?rows:rows.slice(0,lim),groups={};
  shown.forEach(r=>{(groups[r.grp]=groups[r.grp]||[]).push(r)});
  return `<div class="card"><div class="hd"><h2>Since baseline</h2><span style="flex:1"></span><span class="small mute">${imp} improved · ${std} steady · ${wor} worse</span></div>
  ${Object.entries(groups).map(([g,rs])=>`<div class="o-grp">${g?esc(g):"Your measures"}</div>${rs.map(ovRow).join("")}`).join("")}
  <div class="o-lgd"><span>Better than baseline</span><span class="o-w">Worse than baseline</span></div>
  ${rows.length>lim?`<button class="b sm sec o-more" data-onclick="A.toggle('ovAllM')">${S.ovAllM?"Show fewer":"Show all "+rows.length+" measures"}</button>`:""}</div>`}
function ovMini(vals){if(!vals.length)return"";const W=160,H=34,p=4,lo=1,hi=5;
  const x=i=>vals.length===1?W/2:p+i*(W-2*p)/(vals.length-1),y=v=>H-p-(v-lo)/(hi-lo)*(H-2*p);
  const d=vals.map((v,i)=>(i?"L":"M")+x(i).toFixed(1)+" "+y(v).toFixed(1)).join(" ");
  return `<svg class="o-msp" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Mood over the last ${vals.length} session${vals.length===1?"":"s"}: ${vals.join(", ")}"><path d="${d} L${x(vals.length-1)} ${H} L${x(0)} ${H}Z" fill="rgba(41,171,167,.15)"/><path d="${d}" fill="none" stroke="#29ABA7" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>${vals.map((v,i)=>`<circle cx="${x(i)}" cy="${y(v)}" r="2.6" fill="#29ABA7"/>`).join("")}</svg>`}
function aboutCard(a){const ag=ageOf(a),row=(k,v)=>v?`<dt>${k}</dt><dd>${v}</dd>`:"";
  return `<div class="card"><div class="hd"><h2>About</h2><span style="flex:1"></span><button class="b sm sec" data-onclick="A.tab('record')">Edit</button></div><dl class="abt">${row("Age",ag!=null?ag+(a.dob?" (born "+fmt(a.dob)+")":""):"")}${row("Organisation",esc(a.organisation||""))}${row("Experience",esc(a.experience||""))}${row("Phone",a.phone?`<a href="tel:${esc(a.phone.replace(/[^0-9+]/g,""))}">${esc(a.phone)}</a>`:"")}${row("Email",a.email?`<a href="mailto:${esc(a.email)}">${esc(a.email)}</a>`:"")}${row("Address",nl2(a.address))}</dl></div>`}
function tOverview(a){
  const t=today(),ss=sess(a.id),l=lastSession(a.id),ops=openSteps(a.id),att=attention(a),c=complete(a),rows=ovRows(a);
  const flags=att.filter(x=>x.lvl!=="info"),top=att.find(x=>x.lvl==="bad")||att.find(x=>x.lvl==="warn");
  const nc=comps(a.id).find(x=>cLive(x,t)),moods=ss.filter(s=>s.mood).map(s=>+s.mood),since=l?days(l.date,t):null;
  const nx=ops.slice().sort((x,y)=>(stepAt(x).due||"9999").localeCompare(stepAt(y).due||"9999"))[0];
  const setupStep=!(a.goals||[]).length||!(a.consent&&a.consent.recorded)?"record":!asmt(a.id).some(x=>x.baseline)?"assess":"sessions";
  const bar=top?`<div class="o-ovbar ${top.lvl}" role="alert"><span class="o-dt"></span><b>${top.lvl==="bad"?"Urgent":"Note"}:</b> ${esc(top.txt)}<span style="flex:1"></span><span class="small mute">${flags.length} flag${flags.length===1?"":"s"} · a prompt for your judgment, not a diagnosis</span>${flags.length>1?`<div class="o-flags">${flags.filter(x=>x!==top).map(x=>`<span class="small">• ${esc(x.txt)}</span>`).join("")}</div>`:""}</div>`
    :`<div class="o-ovbar"><span class="o-dt"></span><b>No flags</b><span class="mute">Nothing needs action right now</span><span style="flex:1"></span><span class="small mute">${c.pct<100?`<a href="#" data-onclick="A.tab('${setupStep}');return false">Record ${c.pct}% set up</a>`:"✓ Record complete"}</span></div>`;
  return `<div class="ovs">${bar}
  <div class="o-tiles">
    <button class="o-tl o-oc" data-onclick="A.tab('sessions')"><span class="o-k">Sessions</span><span class="o-v">${ss.length}</span><span class="o-s">${l?`Last ${since===0?"today":since===1?"yesterday":since+" days ago"}`:"None yet"}</span></button>
    <button class="o-tl o-tea" data-onclick="A.tab('sessions')"><span class="o-k">Mood</span>${moods.length?`<span class="o-v">${moods[moods.length-1]}<small>/5</small></span>${ovMini(moods.slice(-8))}`:`<span class="o-t mute">Not rated yet</span>`}</button>
    <button class="o-tl o-acc" data-onclick="A.tab('sessions')"><span class="o-k">Next step</span>${nx?`<span class="o-t">${esc(nx.nextStep)}</span><span class="o-s">${stepAt(nx).due?(stepAt(nx).due<t?"Was due":"Follow-up")+" "+fmtST(stepAt(nx).due,stepAt(nx).dueTime):"No appointment booked"}</span>`:`<span class="o-t mute">None open</span>`}</button>
    <button class="o-tl o-pk" data-onclick="A.tab('comps')"><span class="o-k">Next competition</span>${nc?`<span class="o-t">${esc(nc.name)}</span><span class="o-s">${cStat(nc)} · ${nc.plan?"plan ready":"no plan yet"}</span>`:`<span class="o-t mute">None planned</span>`}</button>
  </div>
  <div class="o-two"><div class="ovs">
    <div class="card"><div class="hd"><h2>Goals</h2><span style="flex:1"></span><button class="b sm sec" data-onclick="A.tab('record')">${(a.goals||[]).length?"Edit":"Add goals"}</button></div>${(a.goals||[]).length?(()=>{const gp=goalProg(a),dn=a.goalsDone||[];return `<div class="small mute" id="gprog">${gp.done} of ${gp.total} reached</div><div class="meter" aria-hidden="true" style="margin:6px 0 10px"><i style="width:${gp.done?Math.max(6,gp.pct):0}%"></i></div><div class="o-goals">${a.goals.map((g,i)=>`<button type="button" class="o-goal gt${dn.includes(g)?" on":""}" aria-pressed="${dn.includes(g)}" title="Tick when this goal has been reached" data-onclick="A.goalTick(${i})"><i></i>${esc(g)}</button>`).join("")}</div>`})():'<div class="o-empty" style="padding:0">No goals written yet.</div>'}</div>
    ${hasDetails(a)?aboutCard(a):""}
    ${ovChange(a,rows)}
  </div><div class="ovs">
    <div class="card o-ls"><div class="hd"><h2>Last session</h2><span style="flex:1"></span><button class="b sm" data-onclick="A.tab('sessions')">+ New session</button></div>
      ${l?`<div class="o-when"><b style="color:var(--ink)">${fmt(l.date)}</b>${l.mood?`<span class="tag">mood ${l.mood}/5</span>`:""}</div><blockquote>${esc(l.note)||'<span class="mute">No note.</span>'}</blockquote>`:'<div class="o-empty">No session recorded yet.</div>'}
      <h3 style="margin:0 0 4px">Open next steps</h3>${ops.length?ops.map(s=>`<div class="o-stp"><button class="o-bx" data-onclick="A.doneStep('${s.id}')" aria-label="Mark done: ${esc(s.nextStep)}" title="Mark done"></button><div><b>${esc(s.nextStep)}</b>${s.cue?`<div class="small mute">When ${esc(s.cue)}</div>`:""}<div class="small">${stepLine(s)}</div></div></div>`).join(""):'<span class="mute small">None.</span>'}</div>
    ${nc?`<div class="card"><div class="o-cd"><div class="o-cdn">${cOn(nc,t)&&cLen(nc)>1?`<div><b>Day ${days(nc.date,t)+1}</b><span>of ${cLen(nc)}</span></div>`:`<div><b>${Math.max(0,days(t,nc.date))}</b><span>day${days(t,nc.date)===1?"":"s"}</span></div>`}</div><div><div class="small mute">Next competition · priority ${esc(nc.priority)}</div><b>${esc(nc.name)}</b><div class="small mute">${fmtR(nc)}</div></div></div><div class="row" style="margin-top:12px">${nc.plan?`<span class="tag ok">Plan ready${nc.plan.readiness?" · readiness "+nc.plan.readiness+"/5":""}</span>`:'<span class="tag warn">No pre-competition plan yet</span>'}<span style="flex:1"></span><button class="b sm ${nc.plan?"sec":""}" data-onclick="A.tab('comps')">${nc.plan?"View plan":"Make the plan"}</button></div></div>`:""}
    ${c.pct<100?`<div class="card"><div class="hd"><h2>Finish setting up</h2><span style="flex:1"></span>${ring(c.pct,40)}</div><p class="small mute" style="margin:0 0 10px">${c.st.filter(x=>!x[1]).map(x=>esc(x[0])).join(" · ")}</p><button class="b sm" data-onclick="A.tab('${setupStep}')">Do the next step</button></div>`:""}
  </div></div></div>`;
}
const fmtTs=ts=>{const d=ts?new Date(ts):null;return d&&!isNaN(d)?d.toLocaleString([],{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"}):""};
const ageOf=a=>{if(a.dob&&DATE_RE.test(a.dob)){const d=new Date(a.dob+"T00:00:00"),n=new Date(today()+"T00:00:00");let y=n.getFullYear()-d.getFullYear();if(n.getMonth()<d.getMonth()||(n.getMonth()===d.getMonth()&&n.getDate()<d.getDate()))y--;return y>=0?y:null}
  if(typeof a.age==="number"){return a.age+(a.ageOn&&DATE_RE.test(a.ageOn)?Math.max(0,Math.floor(days(a.ageOn,today())/365.25)):0)}return null};
const hasDetails=a=>["dob","age","experience","organisation","phone","email","address"].some(k=>a[k]);
const detailFields=(a,p)=>{const g=k=>esc(a[k]||"");return `<div class="f2"><div><label class="l" for="${p}dob">Date of birth</label><input class="i" id="${p}dob" type="date" name="dob" value="${g("dob")}" max="${today()}" autocomplete="off"></div><div><label class="l" for="${p}age">Age <span class="mute small">(only if you do not have the date of birth)</span></label><input class="i" id="${p}age" name="age" type="number" inputmode="numeric" min="3" max="100" value="${a.dob||ageOf(a)==null?"":ageOf(a)}" autocomplete="off"></div>
  <div><label class="l" for="${p}org">Organisation</label><input class="i" id="${p}org" name="organisation" maxlength="120" value="${g("organisation")}" placeholder="Club, academy, institute or team" autocomplete="off"></div><div><label class="l" for="${p}exp">Experience</label><input class="i" id="${p}exp" name="experience" maxlength="200" value="${g("experience")}" placeholder="e.g. 8 years, national level" autocomplete="off"></div>
  <div><label class="l" for="${p}ph">Phone number</label><input class="i" id="${p}ph" name="phone" type="tel" inputmode="tel" maxlength="20" value="${g("phone")}" autocomplete="off"></div><div><label class="l" for="${p}em">Email <span class="mute small">(optional)</span></label><input class="i" id="${p}em" name="email" type="email" inputmode="email" maxlength="120" value="${g("email")}" autocomplete="off"></div></div>
  <label class="l" for="${p}ad">Address</label><textarea class="i" id="${p}ad" name="address" rows="2" maxlength="300" autocomplete="off">${g("address")}</textarea>`};
/* Reads the personal details from a form onto the athlete. Returns [fieldName, message] when something is wrong, otherwise null. */
function applyDetails(a,f){const g=k=>(f.get(k)||"").trim(),dob=g("dob"),age=g("age"),ph=g("phone"),em=g("email");
  if(dob&&(!DATE_RE.test(dob)||dob>today()||dob<"1900-01-01"))return["dob","Check the date of birth. It cannot be in the future."];
  if(!dob&&age&&!(/^\d{1,3}$/.test(age)&&+age>=3&&+age<=100))return["age","Age must be a whole number from 3 to 100."];
  if(ph&&!(PHONE_RE.test(ph)&&(ph.match(/\d/g)||[]).length>=6))return["phone","Check the phone number. Use digits, spaces, + or -."];
  if(em&&!(EMAIL_RE.test(em)&&em.length<=120))return["email","Check the email address, or leave it empty."];
  const was=ageOf(a);a.dob=dob;
  if(dob){a.age=null;a.ageOn=""}else if(age){if(+age!==was||!a.ageOn){a.age=+age;a.ageOn=today()}}else{a.age=null;a.ageOn=""}
  a.organisation=g("organisation").slice(0,120);a.experience=g("experience").slice(0,200);a.phone=ph;a.email=em;a.address=g("address").slice(0,300);return null}
const bad=(e,r)=>{toast(r[1]);const el=e.target.querySelector("[name="+r[0]+"]"),dt=el&&el.closest("details");if(dt)dt.open=true;if(el)el.focus()};
const nl2=t=>esc(t||"").replace(/\n/g,"<br>");
const editedTag=x=>x.editedOn?`<span class="tag" title="This was corrected after it was first saved">Edited ${fmtTs(x.editedOn)}${x.edits>1?" · "+x.edits+" times":""}</span>`:"";
/* The athlete screen: built only from the fields listed here. The private session note is never read by it. */
const VERD_ATH={improved:"better than when you started",worse:"lower than when you started",steady:"about the same as when you started",changed:"different from when you started"};
const tagChips=s=>(s.tags||[]).map(k=>`<span class="tg">${esc((NOTE_TAGS.find(t=>t[0]===k)||[k,k])[1])}</span>`).join("");
function athScreen(a){
  const ss=sess(a.id),moods=ss.filter(s=>typeof s.mood==="number").map(s=>s.mood).slice(-8),ml=moodLine(a),sl=scoreLines(a),goals=a.goals||[],p=db.settings.practitioner,
   steps=openSteps(a.id).slice().sort((x,y)=>(stepAt(x).due||"9999").localeCompare(stepAt(y).due||"9999")),all=ss.filter(s=>s.athleteNote&&s.athleteNote.trim()).reverse(),notes=S.athAll?all:all.slice(0,3);
  const none=t=>`<p class="small" style="color:#555">${t}</p>`;
  /* on screen the athlete sees their own words; the printed copy uses the code when their name may not be used */
  const dual=(t,br)=>{const f=x=>{const e=esc(x);return br?e.replace(/\n/g,"<br>"):e},r=repText(a,t);return r===String(t)?f(t):`<span class="onscr">${f(t)}</span><span class="onprt">${f(r)}</span>`};
  return `<div class="row noprint" style="margin-bottom:12px"><button class="b" data-onclick="A.hideAthlete()">Back to my view</button><button class="b sec" data-onclick="A.printAthlete()">Print a copy for the athlete</button></div>
  <div class="sheet athsheet"><img class="sl" src="${LOGO}" alt="SPPS"><h1>${nameOk(a)?esc(a.name):`<span class="onscr">${esc(a.name)}</span><span class="onprt">${esc(repName(a))}</span>`}: where you are and what is next</h1><p class="small">${esc(a.sport)} · ${fmt(today())}${p?" · with "+esc(p):""}</p>
  <h3>What you are working towards</h3>${goals.length?`<ul>${goals.map(g=>`<li>${dual(g)}</li>`).join("")}</ul>`:none("No goals written yet. We can add them together.")}
  <h3>How you have been feeling</h3>${moods.length?`${ovMini(moods)}<p>${ml?`Your average over the last ${ml.n} session${ml.n===1?"":"s"} was <b>${esc(String(ml.avg))} out of 5</b>${ml.trend?", "+esc(ml.trend):""}.`:""} <span class="small">These are the ratings you gave at your sessions.</span></p>`:none("No mood ratings yet.")}
  <h3>How your scores have moved</h3>${sl.length?`<ul>${sl.map(x=>`<li><b>${esc(x.m)}</b>: ${esc(VERD_ATH[x.v]||VERD_ATH.changed)}</li>`).join("")}</ul><p class="small">Each score is compared only with your own first score, never with other people.</p>`:none("Not enough scores yet to show a change.")}
  <h3>What we agreed</h3>${steps.length?`<ul>${steps.map(s=>`<li><b>${dual(s.nextStep)}</b>${s.cue?" · "+dual(s.cue):""}${stepAt(s).due?`<br><span class="small">Next catch-up: ${fmtST(stepAt(s).due,stepAt(s).dueTime)}</span>`:""}</li>`).join("")}</ul>`:none("Nothing is waiting to be done right now.")}
  ${all.length?`<h3>Notes for you</h3>${notes.map(s=>`<div class="an${s.readOn?"":" nw"}"><div><b>${fmt(s.date)}</b> ${tagChips(s)}${s.readOn?`<span class="tg rd noprint">Read ${fmt(s.readOn)}</span>`:""}</div><p>${dual(s.athleteNote,true)}</p><div class="noprint">${s.readOn?`<button class="b sm sec" data-onclick="A.readNote('${s.id}',false)">Remove read mark</button>`:`<button class="b sm" data-onclick="A.readNote('${s.id}',true)">Athlete has read this</button>`}</div></div>`).join("")}${all.length>3?`<button class="b sm sec noprint" data-onclick="A.toggle('athAll')">${S.athAll?"Show only the latest 3":"Show all "+all.length+" notes"}</button>`:""}`:""}
  <div class="foot">This page shows only what you and your practitioner chose to show you. It is private to you. Ask your practitioner if you want anything on it explained or changed.</div></div>`}
function apRow(q,o){o=o||{};const a=ath(q.athleteId)||{name:"?"},wait=apWaiting(q),sx=db.sessions.find(x=>x.apptId===q.id),
   stt={booked:["Booked",""],held:["Attended","ok"],noshow:["Did not attend",""],cancelled:["Cancelled"+(q.by==="athlete"?" by athlete":q.by==="me"?" by me":""),""]}[q.st]||["Booked",""];
  return `<div class="item"><div class="row"><b>${o.name?`<a href="#" data-onclick="A.go('athlete','${q.athleteId}','appts');return false">${esc(a.name)}</a> · `:""}${esc(fmtS(q.date))}${q.apTime?", "+esc(tmS(q.apTime))+" to "+esc(tmS(mhm(apEnd(q)))):""}</b>
   ${q.apTime?"":'<span class="tag warn">Time to be fixed</span>'}<span class="tag">${q.what==="session"?"Session":"Follow-up"}</span><span class="tag ${stt[1]}">${stt[0]}</span>${wait?'<span class="tag">Waiting for an outcome</span>':""}</div>
   ${sx&&sx.nextStep?`<div class="small mute">Next step: ${esc(sx.nextStep)}</div>`:""}${q.note?`<div class="small mute">${esc(q.note)}</div>`:""}
   ${q.log.length?`<details class="fuh small" style="margin-top:4px"><summary>Date history (${q.log.length})</summary><ul style="margin:6px 0 0;padding-left:18px">${q.log.map(e=>`<li>${esc(apLine(e))}</li>`).join("")}</ul></details>`:""}
   <div class="row" style="margin-top:6px">${q.st==="booked"?`<button class="b sm" data-onclick="A.apHeld('${q.id}')">Attended</button><button class="b sm sec" data-onclick="A.apOut('${q.id}')">Did not happen</button><button class="b sm sec" data-onclick="A.apMove('${q.id}')">Move</button>${q.apTime?"":`<button class="b sm sec" data-onclick="A.apTime('${q.id}')">Set time</button>`}<button class="b sm sec" data-onclick="A.apDel('${q.id}')" title="Remove a booking made by mistake">Remove</button>`:`<button class="b sm sec" data-onclick="A.apReopen('${q.id}')" title="Reopen to correct what was recorded; the history is kept">Reopen</button>`}</div></div>`}
function stepChip(s){if(!s.nextStep)return"";const q=apOf(s),t=today();
  const tag=`<span class="tag ${s.done?"ok":""}">${s.done?"Done":"Next step"}: ${esc(s.nextStep)}${q?" · follow-up "+esc(fmtT(q.date,q.apTime))+(q.st==="booked"?"":" ("+(AP_LABEL[q.st]||q.st).toLowerCase()+")"):""}</span>`,cue=s.cue?`<span class="small mute"> when ${esc(s.cue)}</span>`:"";
  const btn=s.done?` <button class="b sm sec" data-onclick="A.stepReopen('${s.id}')" title="Reopen to correct what was recorded">Reopen</button>`:` <button class="b sm sec" data-onclick="A.doneStep('${s.id}')" title="Marking done locks this session so it can't be edited">Done</button>`+(q&&q.st==="booked"?` <button class="b sm sec" data-onclick="A.apOut('${q.id}')">Did not happen</button>`:` <button class="b sm sec" data-onclick="A.apBook('${s.athleteId}')">Book appointment</button>`);
  return tag+cue+btn}
function stepLine(s){const q=apOf(s),t=today();return q&&q.st==="booked"?`<span class="tag">${q.date<t?"Was due · ":"Follow-up "}${esc(fmtT(q.date,q.apTime))}</span> <button class="b sm sec" data-onclick="A.apOut('${q.id}')">Did not happen</button>`:`<span class="tag warn">No appointment booked</span> <button class="b sm sec" data-onclick="A.apBook('${s.athleteId}')">Book</button>`}
function tAppts(a){const t=today(),bkd=S.apd&&S.apd>=t?S.apd:"",m=apAth(a.id),up=m.filter(q=>q.st==="booked"),past=m.filter(q=>q.st!=="booked").reverse(),nr=needsRebook().find(n=>n.a.id===a.id),now=new Date(),c=S.apm||{y:now.getFullYear(),m:now.getMonth()},first=new Date(c.y,c.m,1),start=new Date(first);start.setDate(1-((first.getDay()+6)%7));
  const by={};m.forEach(q=>{(by[q.date]=by[q.date]||[]).push(q)});const cps=new Set();db.comps.filter(x=>x.athleteId===a.id).forEach(x=>{for(let i=0;i<cLen(x)&&i<60;i++)cps.add(addDays(x.date,i))});let cells="";
  for(let i=0;i<42;i++){const x=new Date(start);x.setDate(start.getDate()+i);const d=iso(x),l=by[d]||[],k=cps.has(d);
    cells+=`<button class="${x.getMonth()!==c.m?"out ":""}${l.length||k?"has ":""}${d===t?"td ":""}${S.apd===d?"sel":""}" data-onclick="A.apDay('${d}')" aria-label="${fmt(d)}${l.length?", "+l.length+" appointment"+(l.length===1?"":"s"):""}${k?", competition":""}">${x.getDate()}${l.length||k?`<span class="dts">${l.slice(0,3).map(q=>q.st==="booked"?'<b class="dd"></b>':q.st==="held"?'<b class="ds"></b>':'<b class="ds" style="background:var(--mute)"></b>').join("")}${k?'<b class="dc"></b>':""}</span>`:""}</button>`}
  const sel=S.apd?(by[S.apd]||[]).slice().sort(apSort):null,selC=S.apd?db.comps.filter(x=>x.athleteId===a.id&&x.date<=S.apd&&cEnd(x)>=S.apd):[];
  return `${nr?`<div class="alert warn"><b>Needs rebooking.</b> ${nr.last.st==="noshow"?"Did not attend":"Cancelled"} on ${esc(fmtS(nr.last.date))} and nothing is booked yet. <button class="b sm" style="margin-left:6px" data-onclick="A.apBook('${a.id}')">Book now</button></div>`:""}
  <div class="card"><div class="hd" style="flex-wrap:nowrap"><h2>Appointments</h2><span style="flex:1"></span><button class="b sm" data-onclick="A.apBook('${a.id}','${bkd}')">Book appointment</button></div>
   <div class="hd" style="flex-wrap:nowrap"><button class="b sec sm" style="padding:0;width:34px" data-onclick="A.apCalMove(-1)" aria-label="Previous month">‹</button><span style="flex:1;text-align:center" class="small">${first.toLocaleDateString(undefined,{month:"long",year:"numeric"})}</span><button class="b sec sm" style="padding:0;width:34px" data-onclick="A.apCalMove(1)" aria-label="Next month">›</button></div>
   <div class="cal">${["M","T","W","T","F","S","S"].map(d=>`<div class="dw">${d}</div>`).join("")}${cells}</div>
   <div class="legend" style="margin-top:8px"><span><b class="lgd" style="background:var(--gold)"></b>Booked</span><span><b class="lgd" style="background:var(--teal)"></b>Attended</span><span><b class="lgd" style="background:var(--mute)"></b>Did not attend or cancelled</span><span><b class="lgd" style="background:var(--pink)"></b>Competition</span></div>
   ${S.apd?`<div style="border-top:1px solid var(--line);margin-top:10px;padding-top:8px"><b>${esc(fmtS(S.apd))}</b>${selC.map(x=>`<div class="alert warn" style="margin:6px 0">Competition: ${esc(x.name)}</div>`).join("")}${sel.length?sel.map(q=>apRow(q)).join(""):'<div class="mute small" style="margin-top:4px">No appointment this day.</div>'}</div>`:""}</div>
  <div class="card" style="margin-top:16px"><h2>Upcoming (${up.length})</h2>${up.length?up.map(q=>apRow(q)).join(""):'<div class="empty">Nothing booked.</div>'}</div>
  <div class="card" style="margin-top:16px"><h2>History (${past.length})</h2>${past.length?past.map(q=>apRow(q)).join(""):'<div class="empty">No past appointments.</div>'}</div>`}
function tSessions(a){
  const list=sess(a.id).slice().reverse(),d=db.drafts[a.id]||{};
  const recent=[...new Set(db.sessions.filter(s=>s.nextStep).sort((x,y)=>y.date.localeCompare(x.date)).map(s=>s.nextStep))].slice(0,4);
  const moods=[["","Not rated"],["1","1 · Very low"],["2","2 · Low"],["3","3 · OK"],["4","4 · Good"],["5","5 · Very good"]];
  const noteFields=(id,val,tg)=>`<label class="l" for="${id}">Note for the athlete <span class="mute small">(optional)</span></label><p class="fhint">The athlete can read this. Write it in plain words, as you would say it to them.</p><textarea class="i" id="${id}" name="athNote">${esc(val||"")}</textarea><div class="chips" role="group" aria-label="Tags for the note for the athlete" style="margin-top:8px">${NOTE_TAGS.map(([k,l])=>`<label><input type="checkbox" name="tag" value="${k}" ${(tg||[]).includes(k)?"checked":""}><span>${l}</span></label>`).join("")}</div>`;
  const editForm=s=>`<div class="item" id="sedit"><form data-onsubmit="A.saveSession(event)"><div class="hd" style="margin-bottom:8px"><h3 style="margin:0">Edit session</h3></div>
   <div class="f2"><div><label class="l" for="ed">Date</label><input class="i" id="ed" type="date" name="date" required value="${esc(s.date)}"></div></div>
   <label class="l">Mood rating</label><div class="chips" role="radiogroup" aria-label="Mood rating">${moods.map(([v,l])=>`<label><input type="radio" name="mood" value="${v}" ${String(s.mood||"")===v?"checked":""}><span>${l}</span></label>`).join("")}</div>
   <label class="l" for="en2">Private note</label><textarea class="i" id="en2" name="note">${esc(s.note||"")}</textarea>
   <label class="l">Interventions used <span class="mute small">(optional; only you see this)</span></label>${ivPicker(s.ivIds,"ive",s.athleteId)}
   ${noteFields("ean",s.athleteNote,s.tags)}
   <div class="f2"><div><label class="l" for="ens">What was agreed?</label><input class="i" id="ens" name="nextStep" value="${esc(s.nextStep||"")}"></div><div><label class="l" for="ecu">When / where will they do it?</label><input class="i" id="ecu" name="cue" value="${esc(s.cue||"")}"></div></div>
   <label class="l" for="edu">Next follow-up date and time <span class="mute small">(date needed if there is a next step; time is optional)</span></label><div class="row"><input class="i" id="edu" type="date" name="due" value="${esc(stepAt(s).due)}" style="max-width:210px" aria-label="Follow-up date"><input class="i" type="time" name="dueTime" value="${esc(stepAt(s).dueTime)}" style="max-width:150px" aria-label="Follow-up time"></div>
   <p class="fhint">You can keep correcting this session until its next step is marked done. After that it is locked. A corrected session shows an "Edited" mark with the date and time.</p>
   <div class="row" style="margin-top:14px"><button class="b">Save changes</button><button type="button" class="b sec" data-onclick="A.cancelEdit()">Cancel</button></div></form></div>`;
  return `<div class="card"><div class="hd"><h2>New session note</h2><span style="flex:1"></span><button type="button" class="b sm sec" data-onclick="A.showAthlete()">Athlete screen</button><span class="small mute" id="dmsg">${d.ts?"Draft restored from "+new Date(d.ts).toLocaleString([], {day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}):""}</span>${d.ts?'<button class="b sm sec" type="button" data-onclick="A.discardDraft()">Discard draft</button>':""}</div>
  <form data-onsubmit="A.addSession(event)" data-oninput="A.draft(this)" data-onchange="A.draft(this)">
  <fieldset><legend>Quick log</legend>
   <label class="l" for="sdate">Session date</label><input class="i" id="sdate" type="date" name="date" value="${esc(d.date||today())}" style="max-width:210px" required>
   <label class="l" style="margin-top:12px">Mood today</label><div class="chips" role="radiogroup" aria-label="Mood rating">${moods.map(([v,l])=>`<label><input type="radio" name="mood" value="${v}" ${String(d.mood||"")===v?"checked":""}><span>${l}</span></label>`).join("")}</div>
   <label class="l" for="sn" style="margin-top:12px">Short note <span class="mute small">(only you see this; never in a coach summary)</span></label><textarea class="i" id="sn" name="note" rows="2" placeholder="One or two lines is enough" aria-label="Short private note">${esc(d.note||"")}</textarea>
   <details class="ivd" style="margin-top:12px" open><summary>Interventions used <span class="mute small">(optional; only you see this)</span></summary><div style="margin-top:8px">${ivPicker(d.ivIds,"ivq",a.id,d.ivAdd)}</div></details>
   <label class="l" for="ns" style="margin-top:12px">One next step <span class="mute small">(optional)</span></label><input class="i" id="ns" name="nextStep" value="${esc(d.nextStep||"")}" placeholder="e.g. Rehearse pre-event plan" data-oninput="A.autoDue(this)">${recent.length?`<div class="recent"><span class="lb">Reuse a recent next step</span><div class="chips">${recent.map(r=>`<button type="button" class="b sm sec rc" data-onclick="A.pickStep(this.dataset.t)" data-t="${esc(r)}" title="${esc(r)}">${esc(r)}</button>`).join("")}</div></div>`:""}
   <label class="l" for="due" style="margin-top:12px">Follow-up date</label><div class="row"><input class="i" id="due" type="date" name="due" value="${esc(d.due||"")}" style="max-width:210px" aria-label="Follow-up date"><button type="button" class="b sm sec" data-onclick="A.due(3)">+3 days</button><button type="button" class="b sm sec" data-onclick="A.due(7)">+1 week</button><button type="button" class="b sm sec" data-onclick="A.due(14)">+2 weeks</button></div><p class="small mute" id="duehint" style="margin:6px 0 0">${d.nextStep&&d.due?"":"A next step needs a follow-up date. Typing one fills in one week ahead."}</p>
  </fieldset>
  <button class="b">Save session</button>
  <details class="more" style="margin-top:14px"${d.athNote||d.cue||d.dueTime?" open":""}><summary>More options: note for the athlete, when and where, follow-up time</summary>
   <div class="f2" style="margin-top:10px"><div><label class="l" for="cue">When / where will they do it?</label><input class="i" id="cue" name="cue" value="${esc(d.cue||"")}" placeholder="e.g. in the call room before each heat"></div><div><label class="l" for="dtm">Follow-up time <span class="mute small">(optional)</span></label><input class="i" id="dtm" type="time" name="dueTime" value="${esc(d.dueTime||"")}" style="max-width:150px"></div></div>
   <div style="margin-top:10px">${noteFields("san",d.athNote,d.tags)}</div></details></form></div>
  <div class="card" style="margin-top:16px"><h2>History (${list.length})</h2>${list.length?list.map(s=>S.sedit===s.id?editForm(s):`<div class="item"><div class="row"><b>${fmt(s.date)}</b>${s.mood?`<span class="tag">mood ${s.mood}/5</span>`:""}${editedTag(s)}<span style="flex:1"></span>${s.done?`<span class="small mute" title="Marked done, so it can no longer be edited">Locked${s.doneDate?" · done "+fmt(s.doneDate):""}</span>`:`<button class="b sm sec" data-onclick="A.editSession('${s.id}')">Edit</button>`}<button class="b sm sec" data-onclick="A.ivSession('${s.id}')" title="Tag what you used. Works on locked sessions too">Interventions</button><button class="b sm sec" data-onclick="A.delSession('${s.id}')">Delete</button></div><p style="margin:6px 0">${esc(s.note)||'<span class="mute">No note.</span>'}</p>${ivTags(s).length?`<div class="row" style="gap:6px;margin:0 0 6px" aria-label="Interventions used">${ivTags(s).map(n=>`<span class="tag">${esc(n)}</span>`).join("")}</div>`:""}${s.athleteNote?`<div class="anote"><div class="small mute">Note for the athlete ${tagChips(s)}</div><p style="margin:4px 0">${esc(s.athleteNote).replace(/\n/g,"<br>")}</p><div class="row">${s.readOn?`<span class="tag ok">Read by the athlete ${fmt(s.readOn)}</span><button class="b sm sec" data-onclick="A.readNote('${s.id}',false)">Remove read mark</button>`:`<span class="tag">Not marked as read</span><button class="b sm sec" data-onclick="A.readNote('${s.id}',true)">Athlete has read this</button>`}</div></div>`:""}${stepChip(s)}</div>`).join(""):'<div class="empty">No sessions yet.</div>'}</div>`;
}
/* performance profile scores: importance and self-rating out of 10; gap = importance - rating, shown as % of the 10-point scale */
const isProf=x=>x.kind==="profile"&&typeof x.importance==="number";
/* Progress tab: one card per performance-profile factor, importance and self-rating over time on the fixed 0-10 scale, and how the gap has moved */
function spark2(pts){const W=340,H=110,p=24,n=pts.length,x=i=>p+(n===1?(W-2*p)/2:i*(W-2*p)/(n-1)),y=v=>H-p-v/10*(H-2*p);
  const ln=(k,c)=>`<path d="${pts.map((q,i)=>(i?"L":"M")+x(i).toFixed(1)+" "+y(q[k]).toFixed(1)).join(" ")}" fill="none" stroke="${c}" stroke-width="2.5"/>`+pts.map((q,i)=>`<circle cx="${x(i)}" cy="${y(q[k])}" r="4" fill="${c}"><title>${esc(fmt(q.date))}: ${k==="im"?"importance":"self-rating"} ${q[k]}</title></circle>`).join("");
  const lb=(i,k,dy)=>`<text x="${x(i)}" y="${y(pts[i][k])+dy}" text-anchor="middle" style="fill:var(--ink)">${pts[i][k]}</text>`;
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Importance and self-rating over time, out of 10"><line x1="${p}" y1="${H-p}" x2="${W-p}" y2="${H-p}" stroke="var(--line)"/>${ln("im","var(--ocean)")}${ln("sc","var(--teal)")}${[0,n-1].filter((v,i,a)=>a.indexOf(v)===i).map(i=>lb(i,"im",-9)+lb(i,"sc",16)).join("")}<text x="${p}" y="${H-6}">${esc(fmt(pts[0].date))}</text><text x="${W-p}" y="${H-6}" text-anchor="end">${esc(fmt(pts[n-1].date))}</text></svg></div><div class="legend"><span><b class="lgd" style="background:var(--ocean)"></b>Importance</span><span><b class="lgd" style="background:var(--teal)"></b>Self-rating</span></div>`}
function profProg(n,li){const base=li.find(x=>x.baseline)||li[0],last=li[li.length-1],bg=gapOf(base),lg=gapOf(last),more=base!==last;
  const d=Math.abs(lg.g)-Math.abs(bg.g),v=!more?"":Math.abs(d)<1?"steady":d<0?"narrowing":"widening";
  const msg={narrowing:"The athlete now rates themselves closer to how much this factor matters to them.",widening:"The athlete now rates themselves further from how much this factor matters to them.",steady:"Importance and self-rating are about as far apart as at baseline."};
  return `<div class="card pfp"><div class="hd"><h2>${esc(n)}</h2><span class="tag">Profile</span>${v?`<span class="tag ${v==="narrowing"?"ok":""}">Gap ${v}</span>`:""}</div>${spark2(li.map(x=>({date:x.date,im:x.importance,sc:x.score})))}
   <div class="small mute" style="margin-top:6px">Now: importance ${last.importance} · self-rating ${last.score} · gap ${gapTxt(last)}</div>
   ${more?`<p>Gap <b>${gapTxt(base)}</b> at baseline, <b>${gapTxt(last)}</b> now. ${msg[v]}</p><p class="small mute">Based on ${li.length} scores${li.length<3?"; with fewer than three, treat this as provisional":""}. Gap changes under 1 point (10% of the scale) are called steady. A score is a prompt for a conversation with the athlete, not a diagnosis.</p>`:'<p class="mute">Baseline only. Add a later score to see how the gap changes.</p>'}</div>`}
const gapOf=x=>{const g=Math.round((x.importance-x.score)*100)/100;return{g,p:Math.round(g*10)}};
const gapTxt=x=>{const o=gapOf(x);return (o.g>0?"+":"")+o.g+" ("+(o.p>0?"+":"")+o.p+"%)"};
function profCard(a){const last={};asmt(a.id).filter(isProf).forEach(x=>{const k=x.instrument;if(!last[k]||x.date>=last[k].date)last[k]=x});const rows=Object.values(last).sort((x,y)=>gapOf(y).g-gapOf(x).g);if(!rows.length)return"";
  return `<div class="card" style="margin-bottom:16px"><h2>Performance profile (latest per factor)</h2><p class="mute small" style="margin:0 0 10px">Gap = importance minus self-rating, shown as a share of the 10-point scale. A positive gap means the factor matters more to the athlete than they currently rate it.</p>${rows.map(x=>{const o=gapOf(x);return `<div style="margin:10px 0"><div class="row"><b>${esc(x.instrument)}</b><span style="flex:1"></span><span class="tag ${o.g>=3?"warn":""}">Gap ${gapTxt(x)}</span></div><div class="small mute">Importance ${x.importance} · self-rating ${x.score} · ${fmt(x.date)}</div><div style="display:grid;gap:3px;margin-top:4px"><div style="height:7px;border-radius:9px;background:var(--line)"><div style="height:7px;border-radius:9px;background:var(--ocean);width:${x.importance*10}%"></div></div><div style="height:7px;border-radius:9px;background:var(--line)"><div style="height:7px;border-radius:9px;background:var(--teal);width:${x.score*10}%"></div></div></div></div>`}).join("")}<div class="legend" style="margin-top:8px"><span><b class="lgd" style="background:var(--ocean)"></b>Importance</span><span><b class="lgd" style="background:var(--teal)"></b>Self-rating</span></div></div>`}
const scoreEdit=x=>{const prof=isProf(x);return `<tr><td colspan="4"><form id="aedit" data-onsubmit="A.saveScore(event)"><h3 style="margin:0 0 8px">Edit score: ${esc(x.instrument)}</h3><div class="f2"><div><label class="l" for="eadt">Date</label><input class="i" id="eadt" type="date" name="date" required value="${esc(x.date)}"></div><div><label class="l" for="esc">${prof?"Self-rating now (0-10)":"Score"}</label><input class="i" id="esc" name="score" type="number" inputmode="decimal" step="any" required value="${esc(String(x.score))}"></div>${prof?`<div><label class="l" for="eim">Importance to the athlete (0-10)</label><input class="i" id="eim" name="importance" type="number" inputmode="decimal" step="any" min="0" max="10" required value="${esc(String(x.importance))}"></div>`:`<div><label class="l" for="edr">Better is…</label><select class="i" id="edr" name="dir">${[["higher","Higher score"],["lower","Lower score"],["none","No better direction"]].map(([v,l])=>`<option value="${v}" ${x.dir===v?"selected":""}>${l}</option>`).join("")}</select></div>`}</div><p class="fhint">A corrected score shows an "Edited" mark with the date and time. To change the measure's name, delete this score and add it again.</p><div class="row"><button class="b">Save changes</button><button type="button" class="b sec" data-onclick="A.cancelScore()">Cancel</button></div></form></td></tr>`};
function tAssess(a){
  const list=asmt(a.id).slice().reverse();const insts=[...new Set(db.assessments.map(x=>x.instrument))];
  const pm=S.asMode==="profile",facs=[...new Set(db.assessments.filter(isProf).map(x=>x.instrument))];
  return `${resultsCard(a)}${profCard(a)}
  <div class="card"><div class="hd"><h2>Add another score</h2></div><div class="row" style="margin-bottom:12px" role="group" aria-label="Kind of score"><button type="button" class="b sm ${pm?"sec":""}" aria-pressed="${!pm}" data-onclick="A.asMode('single')">Single score</button><button type="button" class="b sm ${pm?"":"sec"}" aria-pressed="${pm}" data-onclick="A.asMode('profile')">Importance and rating</button></div>
  ${pm?`<form id="profform" data-onsubmit="A.addProfile(event)" data-oninput="A.gapPrev(this)"><p class="mute small" style="margin:0 0 10px">For a performance profile: how important the factor is to the athlete, and how they rate themselves on it now, each out of 10.</p><div class="f2"><div><label class="l" for="pf">Factor</label><input class="i" id="pf" name="instrument" list="facs" required placeholder="e.g. Pre-shot routine"><datalist id="facs">${facs.map(i=>`<option value="${esc(i)}">`).join("")}</datalist></div><div><label class="l" for="pi">Importance to the athlete (0-10)</label><input class="i" id="pi" name="importance" type="number" inputmode="decimal" step="any" min="0" max="10" required></div><div><label class="l" for="pr">Self-rating now (0-10)</label><input class="i" id="pr" name="score" type="number" inputmode="decimal" step="any" min="0" max="10" required></div><div><label class="l" for="pd">Date</label><input class="i" id="pd" type="date" name="date" value="${today()}"></div></div>
  <p id="gapp" class="small" style="margin:10px 0 0" aria-live="polite">Gap: enter both values.</p>
  <label class="small" style="display:flex;gap:8px;align-items:center;margin:12px 0"><input type="checkbox" name="baseline"> Mark as baseline (the first score for a factor is baseline automatically)</label><button class="b">Save factor</button></form>`:`<form data-onsubmit="A.addAssess(event)"><div class="f2"><div><label class="l" for="ins">Measure</label><input class="i" id="ins" name="instrument" list="insts" required placeholder="e.g. Confidence (1-10)"><datalist id="insts">${insts.map(i=>`<option value="${esc(i)}">`).join("")}</datalist></div><div><label class="l" for="sc">Score</label><input class="i" id="sc" name="score" type="number" step="any" required></div><div><label class="l" for="dir">Better is…</label><select class="i" id="dir" name="dir"><option value="higher">Higher score</option><option value="lower">Lower score</option><option value="none">No better direction</option></select></div><div><label class="l" for="adate">Date</label><input class="i" id="adate" type="date" name="date" value="${today()}"></div></div>
  <label class="small" style="display:flex;gap:8px;align-items:center;margin:12px 0"><input type="checkbox" name="baseline"> Mark as baseline (the first score for a measure is baseline automatically)</label><button class="b">Save score</button></form>`}</div>
  <div class="card" style="margin-top:16px"><h2>Scores (${list.length})</h2>${list.length?`<div class="tw"><table class="stk"><tr><th>Date</th><th>Measure</th><th>Score</th><th></th></tr>${list.map(x=>S.aedit===x.id?scoreEdit(x):`<tr><td>${fmt(x.date)}</td><td>${esc(x.instrument)}${isProf(x)?' <span class="tag">Profile</span>':""}</td><td>${x.score}${isProf(x)?`<div class="small mute">Importance ${x.importance} · gap ${gapTxt(x)}</div>`:""}${x.editedOn?`<div>${editedTag(x)}</div>`:""}</td><td><div class="row"><button class="b sm sec" data-onclick="A.editScore('${x.id}')">Edit</button>${x.baseline?'<span class="tag ok">Baseline</span>':`<button class="b sm sec" data-onclick="A.setBase('${x.id}')">Set as baseline</button>`}<button class="b sm sec" data-onclick="A.delAssess('${x.id}')">Delete</button></div></td></tr>`).join("")}</table></div>`:'<div class="empty">No scores yet.</div>'}</div>`;
}
function tProgress(a){
  const ser=seriesBy(a.id),moods=sess(a.id).filter(s=>s.mood).map(s=>({date:s.date,v:s.mood}));
  const pcs=Object.entries(ser).filter(([,li])=>isProf(li[0])).map(([n,li])=>profProg(n,li)).join(""),
  cards=Object.entries(ser).filter(([,li])=>!isProf(li[0])).map(([n,li])=>{const c=change(li);const pts=li.map(x=>({date:x.date,v:x.score,base:x.baseline}));const lower=li[0].dir==="lower";
   return `<div class="card"><div class="hd"><h2>${esc(n)}</h2>${c?`<span class="tag ${c.verdict==="improved"?"ok":""}">${c.verdict}</span>`:""}</div>${spark(pts)}${c?`<p>${c.diff>=0?"Up":"Down"} <b>${STYPES[c.last.stype]&&STYPES[c.last.stype].step!=null?Math.round(Math.abs(c.diff)*100)/100+" "+STYPES[c.last.stype].s:Math.abs(c.pct).toFixed(0)+"%"}</b> from baseline (${c.base.score} → ${c.last.score}). ${li[0].dir==="none"?`This measure has no better direction on its own, so the change is <b>${c.verdict}</b>; read it with the athlete.`:`On this measure ${lower?"a lower":"a higher"} score is better, so this is <b>${c.verdict}</b>.`}</p><p class="small mute">Based on ${c.n} scores${c.n<3?"; with fewer than three, treat this as provisional":""}. ${stepTxt(c.last)} A score is a prompt for a conversation with the athlete, not a diagnosis.</p>`:'<p class="mute">Baseline only. Add a later score to see change.</p>'}</div>`}).join("");
  const at=INSIGHT.attendance(db,a.id,today()),dot={held:"var(--ok,#177D69)",noshow:"var(--bad,#c0392b)",cancelled:"var(--warn,#D3A32D)"},
   att=`<div class="card noprint att"><div class="hd"><h2>Attendance and follow-through</h2><span class="tag">Private</span></div>${at.sessions||at.resolved||at.moved||at.cancelledByMe?`<div class="g2" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));margin-bottom:6px">
   <div><div class="small mute">Follow-through</div>${at.planned>=3?`<div style="font-size:30px;font-weight:700">${Math.round(at.compliance)}%</div>`:`<div style="font-size:30px;font-weight:700">–</div>`}<div class="small mute">${at.sessions} attended, ${at.missed} not attended${at.planned>=3?"":" (percentage after three)"}</div></div>
   <div><div class="small mute">Appointment attendance</div>${at.resolved>=3?`<div style="font-size:30px;font-weight:700">${Math.round(at.rate)}%</div>`:`<div style="font-size:30px;font-weight:700">–</div>`}<div class="small mute">${at.held} of ${at.resolved} appointments attended${at.resolved>=3?"":" (percentage after three)"}</div></div></div>
   ${at.recent.length?`<div class="row" style="gap:5px;margin:6px 0" aria-label="Last ${at.recent.length} appointment outcomes, oldest first">${at.recent.map(r=>`<span title="${r==="held"?"Attended":r==="noshow"?"Did not attend":"Cancelled by the athlete"}" style="width:14px;height:14px;border-radius:50%;background:${dot[r]}"></span>`).join("")}</div><p class="small mute" style="margin:0">Green attended, red did not attend, gold cancelled by the athlete. Oldest first.</p>`:""}
   <div class="kv"><span>Sessions attended</span><b>${at.sessions}</b></div><div class="kv"><span>Did not attend</span><b>${at.noshow}</b></div><div class="kv"><span>Cancelled by the athlete</span><b>${at.cancelledByAthlete}</b></div><div class="kv"><span>Moved at the athlete's request</span><b>${at.movedByAthlete}</b></div><div class="kv"><span>Moved or cancelled by you</span><b>${at.movedByMe+at.cancelledByMe}</b></div>
   <p class="small mute" style="margin-top:8px">Follow-through is sessions attended out of sessions attended plus appointments not attended or cancelled by the athlete. Those are counted${at.since?" from "+fmt(at.since)+", when outcomes were first recorded":" once outcomes are recorded"}. Appointments you moved or cancelled yourself do not count against the athlete. This stays in your records only: it is never in athlete or coach summaries, and it does not print.</p>`:'<p class="mute small" style="margin:0">Nothing recorded yet. Sessions you log count as attended. When an appointment passes, mark it Attended or Did not happen on the Appointments tab and attendance builds up here.</p>'}</div>`;
  const iu=INSIGHT.interventions(db,a.id),ivt=`<div class="card noprint ivt"><div class="hd"><h2>Interventions used</h2><span class="tag">Private</span></div>${iu.length?iu.map(x=>`<div class="kv"><span>${esc(x.name)}</span><b>${x.sessions} session${x.sessions===1?"":"s"} · last ${esc(fmtS(x.last))}</b></div>`).join(""):'<p class="mute small" style="margin:0">None tagged yet. Tag what you used on the Sessions tab, or on an older session with its Interventions button.</p>'}<p class="small mute" style="margin-top:8px">Counts come from the tags you add to sessions. This stays in your records only: it is never in athlete or coach summaries, and it does not print.</p></div>`;
  return `<div class="g2 pcards" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">${att}${ivt}${pcs}${cards}${moods.length?`<div class="card"><h2>Mood rating at sessions (1–5)</h2>${spark(moods,{min:1,max:5})}<p class="small mute">The athlete's own rating, as entered at each session.</p></div>`:""}</div>${!pcs&&!cards&&!moods.length?'<div class="empty">No scores or mood ratings to chart yet.</div>':""}`;
}
function resultsCard(a){const t=today();
  if(S.tb)return builderHTML();
  if(S.re){const tl=db.tools.find(x=>x.id===S.re.toolId);if(tl)return entryHTML(a,tl)}
  const mine=db.results.filter(x=>x.athleteId===a.id).sort((x,y)=>y.date.localeCompare(x.date));
  const used=new Map();db.results.forEach(r=>used.set(r.toolId,(used.get(r.toolId)||0)+1));const tools=db.tools.slice().sort((x,y)=>(used.get(y.id)||0)-(used.get(x.id)||0));
  return `<div class="card" style="margin-bottom:16px"><div class="hd"><h2>Questionnaire results</h2><span style="flex:1"></span><button class="b ${tools.length?"sec":""} sm" data-onclick="A.tbOpen()">+ New questionnaire layout</button></div>
  <p class="small mute">Record the results of any standardised questionnaire you are licensed to use. Set up its layout once (name, total and sub-factors, and the kind of score you report), then add results for any athlete.</p>
  ${tools.length?`<div class="tools">${tools.map(x=>`<span class="tl"><button data-onclick="A.reOpen('${x.id}')">+ ${esc(x.name)}</button><button data-onclick="A.tbOpen('${x.id}')" aria-label="Edit ${esc(x.name)} layout">Edit</button></span>`).join("")}</div>`:`<div class="empty small">No layouts yet. Create one for each questionnaire you use; it takes a minute and works for every athlete.</div>`}
  ${mine.length?`<h3>Saved results (${mine.length})</h3>${mine.map(r=>{const c=db.comps.find(x=>x.id===r.compId);return `<div class="item"><div class="row"><b>${esc(r.tool)}</b><span class="mute small">${fmt(r.date)}${c?" · before "+esc(c.name):""}</span><span style="flex:1"></span><button class="b sm sec" data-onclick="A.delResult('${r.id}')">Delete</button></div><div style="margin-top:4px">${r.values.map(v=>`<span class="tag ${v.level==="primary"?"ok":""}">${esc(v.name)}: <b>${v.value}</b> ${STYPES[v.type].s}</span>`).join("")}</div>${r.note?`<div class="small mute" style="margin-top:4px">${esc(r.note)}</div>`:""}</div>`}).join("")}`:""}</div>`}
function builderHTML(){const b=S.tb;const opt=(v,cur,l)=>`<option value="${v}" ${v===cur?"selected":""}>${l}</option>`;
  const rows=b.factors.map((x,i)=>`<div class="frow"><input class="i" name="fn${i}" value="${esc(x.name)}" placeholder="${i===0?"e.g. Total score":"e.g. Worry"}" aria-label="Factor ${i+1} name">
   <select class="i" name="fl${i}" aria-label="Factor ${i+1} level">${opt("primary",x.level,"Primary / total")}${opt("sub",x.level,"Sub-factor")}</select>
   <select class="i" name="ft${i}" aria-label="Factor ${i+1} score type">${Object.entries(STYPES).map(([k,s])=>opt(k,x.type,s.l)).join("")}</select>
   <select class="i" name="fd${i}" aria-label="Factor ${i+1} better direction">${opt("higher",x.dir,"Higher is better")}${opt("lower",x.dir,"Lower is better")}${opt("none",x.dir,"No better direction")}</select>
   <button type="button" class="b sm sec x" data-onclick="A.tbDel(${i})" aria-label="Remove factor ${i+1}">✕</button></div>`).join("");
  return `<div class="card" style="margin-bottom:16px;border-color:var(--acc)"><div class="hd"><h2>${b.id?"Edit questionnaire layout":"New questionnaire layout"}</h2><span style="flex:1"></span><button class="b sec sm" data-onclick="A.tbClose()">Cancel</button></div>
  <form id="tbform" data-onsubmit="A.tbSave(event)" data-oninput="A.tbSync(this)" data-onchange="A.tbSync(this)">
  <div class="f2"><div><label class="l" for="tbn">Questionnaire name</label><input class="i" id="tbn" name="tname" value="${esc(b.name)}" placeholder="e.g. ACSI-28, TOPS-3, your club's own form"></div>
  <div><label class="l" for="tbs">Start from a common layout (factor names only)</label><select class="i" id="tbs" data-onchange="A.tbStarter(this)"><option value="">Choose…</option><option value="csai2">CSAI-2 · 3 subscales</option><option value="sms28">SMS-28 · 7 subscales</option><option value="sas2">SAS-2 · total + 3 subscales</option><option value="acsi28">ACSI-28 · total + 7 subscales</option></select></div></div>
  <label class="l">Factors</label><div class="frh">Name · level · score type you report · which direction is better</div>${rows}
  <button type="button" class="b sm sec" data-onclick="A.tbAdd()">+ Add factor</button>
  <label class="l" for="tbo">Notes for yourself (optional)</label><input class="i" id="tbo" name="tnote" value="${esc(b.note)}" placeholder="e.g. Norms used, version, administration timing">
  <div class="row" style="margin-top:14px"><button class="b">Save layout</button>${b.id?'<button type="button" class="b sec" data-onclick="A.tbDelete()">Delete layout</button>':""}</div></form>
  <p class="small mute" style="margin:12px 0 0">Only names and score types are stored here, never questionnaire items. The layout is shared by all athletes; past results keep the names they were saved with.</p></div>`}
function entryHTML(a,tl){const t=today(),near=comps(a.id).filter(c=>days(t,c.date)<=14&&days(cEnd(c),t)<=14);
  const grp=(lvl,title)=>{const idx=tl.factors.map((x,i)=>i).filter(i=>tl.factors[i].level===lvl);if(!idx.length)return"";
   return `<div class="rgrp"><div class="small mute" style="margin:6px 0 2px">${title}</div>${idx.map(i=>{const x=tl.factors[i];return `<div class="rrow"><div class="nm"><b>${esc(x.name)}</b><span class="small mute">${dirTxt(x.dir)}</span></div>
    <div><input class="i" name="v${i}" type="number" step="any" inputmode="decimal" aria-label="${esc(x.name)} score"><div class="hint" id="h${i}"></div></div>
    <select class="i" name="t${i}" aria-label="${esc(x.name)} score type">${Object.entries(STYPES).map(([k,s])=>`<option value="${k}" ${k===x.type?"selected":""}>${s.l}</option>`).join("")}</select></div>`}).join("")}</div>`};
  return `<div class="card" style="margin-bottom:16px;border-color:var(--acc)"><div class="hd"><h2>Add ${esc(tl.name)} results</h2><span style="flex:1"></span><button class="b sec sm" data-onclick="A.tbOpen('${tl.id}')">Edit layout</button><button class="b sec sm" data-onclick="A.reClose()">Cancel</button></div>
  ${tl.note?`<p class="small mute">${esc(tl.note)}</p>`:""}
  <form id="reform" data-onsubmit="A.saveResult(event)" data-oninput="A.reHint(event)" data-onchange="A.reHint(event)" novalidate>
  <div class="f2"><div><label class="l" for="rdate">Date completed</label><input class="i" id="rdate" type="date" name="date" value="${t}"></div>${near.length?`<div><label class="l" for="rcomp">Before or after a competition? (optional)</label><select class="i" id="rcomp" name="comp"><option value="">Not linked</option>${near.map(c=>`<option value="${c.id}">${esc(c.name)} · ${fmtS(c.date)}</option>`).join("")}</select></div>`:""}</div>
  <p class="small mute" style="margin:12px 0 8px">Enter the scores from the questionnaire's own scoring or report. Leave a factor blank if it was not scored.</p>
  ${grp("primary","Primary / total")}${grp("sub","Sub-factors")}
  <label class="l" for="rnote">Administration note (optional, private)</label><input class="i" id="rnote" name="note" placeholder="e.g. Online version, norms for adult athletes">
  <button class="b" style="margin-top:14px">Save results</button></form></div>`}
function tComps(a){const t=today(),list=comps(a.id),up=list.filter(c=>cLive(c,t)),past=list.filter(c=>cEnd(c)<t).reverse();
  const chips=(name,vals,cur)=>`<div class="chips">${vals.map(([v,l])=>`<label><input type="radio" name="${name}" value="${v}" ${String(cur??"")===String(v)?"checked":""}><span>${l}</span></label>`).join("")}</div>`;
  const planForm=c=>{const p=c.plan||{ifs:[]};const f1=p.ifs[0]||{},f2=p.ifs[1]||{};return `<form id="cpform" class="cpf" data-onsubmit="A.savePlan(event)">
   <label class="l" for="pf">Focus or cue word for this competition</label><input class="i" id="pf" name="focus" value="${esc(p.focus||"")}" placeholder="e.g. Smooth and strong">
   <label class="l" for="pr">Pre-performance routine, in a few words</label><input class="i" id="pr" name="routine" value="${esc(p.routine||"")}" placeholder="e.g. Breath, cue word, set-up, go">
   <label class="l">Plans for likely setbacks</label>
   <div class="ifr"><span>If</span><input class="i" name="if1" value="${esc(f1.if||"")}" placeholder="e.g. I make an early mistake" aria-label="If, first plan"><span>then I will</span><input class="i" name="then1" value="${esc(f1.then||"")}" placeholder="e.g. take one breath and say my cue word" aria-label="Then, first plan"></div>
   <div class="ifr"><span>If</span><input class="i" name="if2" value="${esc(f2.if||"")}" placeholder="e.g. the start is delayed" aria-label="If, second plan"><span>then I will</span><input class="i" name="then2" value="${esc(f2.then||"")}" placeholder="e.g. repeat my warm-up drills" aria-label="Then, second plan"></div>
   <label class="l">Readiness to compete today (athlete's own rating)</label>${chips("ready",[[1,"1 · Not ready"],[2,"2"],[3,"3 · OK"],[4,"4"],[5,"5 · Fully ready"]],p.readiness)}
   <div class="row" style="margin-top:14px"><button class="b">Save plan</button><button type="button" class="b sec" data-onclick="A.closeCompForm()">Cancel</button></div></form>`};
  const reviewForm=c=>{const r=c.review||{};return `<form id="cpform" class="cpf" data-onsubmit="A.saveReview(event)">
   <label class="l" for="rw">What went well? Start here.</label><textarea class="i" id="rw" name="well" style="min-height:70px">${esc(r.well||"")}</textarea>
   <label class="l" for="ra">One thing to adjust next time</label><input class="i" id="ra" name="adjust" value="${esc(r.adjust||"")}">
   <label class="l">Performance, athlete's own rating</label>${chips("rating",[[1,"1 · Poor"],[2,"2"],[3,"3 · As expected"],[4,"4"],[5,"5 · Best yet"]],r.rating)}
   <div class="row" style="margin-top:14px"><button class="b">Save review</button><button type="button" class="b sec" data-onclick="A.closeCompForm()">Cancel</button></div></form>`};
  const datesForm=c=>`<form id="cpform" class="cpf" data-onsubmit="A.saveDates(event)"><label class="l" for="en">Event</label><input class="i" id="en" name="cname" required value="${esc(c.name)}"><div class="f2"><div><label class="l" for="ed1">First day</label><input class="i" id="ed1" type="date" name="cdate" required value="${c.date}"></div><div><label class="l" for="ed2">Last day (empty for a one-day event)</label><input class="i" id="ed2" type="date" name="cend" value="${c.end||""}"></div></div><div class="row" style="margin-top:14px"><button class="b">Save</button><button type="button" class="b sec" data-onclick="A.closeCompForm()">Cancel</button></div></form>`;
  const card=c=>{const fut=cLive(c,t),dd=Math.max(0,days(t,c.date)),open=S.cp&&S.cp.id===c.id,linked=db.results.filter(x=>x.compId===c.id);
   const plan=c.plan?`<div class="plan">${c.plan.focus?`<div><span class="mute">Focus:</span> ${esc(c.plan.focus)}</div>`:""}${c.plan.routine?`<div><span class="mute">Routine:</span> ${esc(c.plan.routine)}</div>`:""}${c.plan.ifs.length?`<ul class="ifl">${c.plan.ifs.map(x=>`<li><span class="mute">If</span> ${esc(x.if)} <span class="mute">→ then</span> ${esc(x.then)}</li>`).join("")}</ul>`:""}</div>`:"";
   const status=fut?(c.plan?`<span class="tag ok">Plan ready${c.plan.readiness?" · readiness "+c.plan.readiness+"/5":""}</span>`:`<span class="tag ${dd<=7?(c.priority==="A"?"bad":"warn"):""}">No pre-competition plan yet</span>`):(c.review?`<span class="tag ok">Reviewed${c.review.rating?" · "+c.review.rating+"/5":""}</span>`:'<span class="tag">Review not done</span>');
   const rev=!fut&&c.review?`<div class="plan">${c.review.well?`<div><span class="mute">Went well:</span> ${esc(c.review.well)}</div>`:""}${c.review.adjust?`<div><span class="mute">Adjust:</span> ${esc(c.review.adjust)}</div>`:""}</div>`:"";
   return `<div class="comp"><div class="row" style="flex-wrap:nowrap"><span class="pri p${c.priority}" title="Priority ${c.priority}">${c.priority}</span><div style="flex:1"><b>${esc(c.name)}</b><div class="small mute">${fmtR(c)} · ${cStat(c)}</div></div></div>
    <div style="margin-top:8px">${status}${linked.length?`<span class="tag">${linked.map(x=>esc(x.tool)).join(", ")} linked</span>`:""}</div>${plan}${rev}
    ${open?(S.cp.mode==="plan"?planForm(c):S.cp.mode==="dates"?datesForm(c):reviewForm(c)):`<div class="row" style="margin-top:10px">${fut?`<button class="b sm ${c.plan?"sec":""}" data-onclick="A.compForm('${c.id}','plan')">${c.plan?"Edit plan":"Make the plan"}</button>`:`<button class="b sm ${c.review?"sec":""}" data-onclick="A.compForm('${c.id}','review')">${c.review?"Edit review":"Add review"}</button>`}<button class="b sm sec" data-onclick="A.compForm('${c.id}','dates')">Edit dates</button><button class="b sm sec" data-onclick="A.delComp('${c.id}')">Delete</button></div>`}</div>`};
  return `<div class="card" style="margin-bottom:16px"><div class="hd"><h2>Add a competition</h2></div><form data-onsubmit="A.addComp(event)"><div class="f2"><div><label class="l" for="cn">Event</label><input class="i" id="cn" name="cname" required placeholder="e.g. State championships"></div><div><label class="l" for="cdt">First day</label><input class="i" id="cdt" type="date" name="cdate" required value="${addDays(t,14)}"></div><div><label class="l" for="cdt2">Last day <span class="mute small">(leave empty for a one-day event)</span></label><input class="i" id="cdt2" type="date" name="cend"></div></div>
   <label class="l">Priority</label>${chips("prio",[["A","A · main target"],["B","B · important"],["C","C · practice event"]],"B")}<p style="margin-top:14px"><button class="b">Add competition</button></p></form></div>
  <div class="g2" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))"><div class="card"><h2>Coming up (${up.length})</h2>${up.length?up.map(card).join(""):'<div class="empty">No upcoming competitions.</div>'}</div>
  <div class="card"><h2>Past (${past.length})</h2>${past.length?past.map(card).join(""):'<div class="empty">None yet.</div>'}</div></div>`}
function restoreCard(){const Rs=S.restore;if(!Rs)return"";const n=(c,w)=>`${c} ${w}${c===1?"":"s"}`;
  if(Rs.step==="preview"){const p=Rs.prev;
    return `<div class="card" id="rvcard" style="margin-top:14px;border-color:var(--acc)"><h3 style="margin-top:0">This backup opened. Replace your records with it?</h3>
    <div class="kv"><span>In the backup</span><span><b>${n(p.athletes,"athlete")}</b> · ${n(p.sessions,"session note")} · ${n(p.scores,"score")} across ${n(p.measures,"measure")} · ${n(p.comps,"competition")}</span></div>
    <div class="kv"><span>Now in your account</span><span>${n(db.athletes.length,"athlete")} · ${n(db.sessions.length,"session note")} · ${n(db.assessments.length,"score")}</span></div>
    ${Rs.exported?`<div class="kv"><span>Backup made</span><span>${esc(new Date(Rs.exported).toLocaleString())}</span></div>`:""}
    ${Rs.old?'<p class="small mute">It was made by an earlier version of SPPS and will be brought up to date as it is restored.</p>':""}
    <p class="small" style="color:var(--warn)">Restoring replaces your current records on every device. The current version stays in Earlier versions, so this can be undone.</p>
    <div class="row" style="margin-top:10px"><button class="b" type="button" id="rvgo" data-onclick="A.restoreApply()">Replace with this backup</button><button type="button" class="b sec" data-onclick="A.cancelRestore()">Cancel</button></div></div>`}
  return `<form class="card" style="margin-top:14px;border-color:var(--acc)" data-onsubmit="A.restoreGo(event)"><h3 style="margin-top:0">Open ${esc(Rs.name)}</h3><p>This backup is encrypted. Enter the passcode that was in use when it was made. Nothing changes until you confirm on the next step.</p>
  <input class="i" id="rp" type="password" autocomplete="off" aria-label="Backup passcode" style="max-width:300px"><div class="row" style="margin-top:10px"><button class="b">Open backup</button><button type="button" class="b sec" data-onclick="A.cancelRestore()">Cancel</button></div></form>`}
/* what goes on the page: an item is included only if the athlete's rule allows it (always, or approved for this summary) */
function snapFor(a,p){const c=a.consent,ok=k=>{const r=rule(c,k);return r==="yes"||(r==="ask"&&(p.ap||[]).includes(k))};
  const sl=scoreLines(a).filter(x=>(p.scores||[]).includes(x.m)),ml=p.mood?moodLine(a):null;
  return {goals:ok("goals")&&a.goals.length?a.goals.slice():null,readiness:ok("readiness")&&p.readiness?+p.readiness:null,concerns:ok("concerns")&&p.concerns?p.concerns:null,support:ok("support")&&p.support?p.support:null,
    scores:ok("scores")&&sl.length?sl:null,moodSum:ok("mood")&&ml?ml:null}}
function sheetHTML(a,n,date,cp){return `<div class="sheet"><img class="sl" src="${LOGO}" alt="SPPS">${cp?`<div class="acopy"><b>Your copy.</b> This is exactly what was shared about you with ${esc(cp.to)} on ${fmt(date)} (${esc(cp.how)}).</div>`:""}<h1>${cp?"Summary shared about you":"Coach summary: "+esc(repName(a))}</h1><p class="small">${cp?esc(repName(a))+" · ":""}${esc(a.sport)} · prepared ${fmt(date)}${db.settings.practitioner?" by "+esc(db.settings.practitioner):""}</p>
    ${n.goals&&n.goals.length?`<h3>Goals the athlete is working on</h3><ul>${n.goals.map(g=>`<li>${esc(repText(a,g))}</li>`).join("")}</ul>`:""}
    ${n.readiness?`<h3>Readiness to train or compete</h3><p><b>${n.readiness}/5</b> (practitioner's rating)</p>`:""}
    ${n.concerns?`<h3>Specific concerns</h3><p>${esc(repText(a,n.concerns)).replace(/\n/g,"<br>")}</p>`:""}
    ${n.support?`<h3>How to support or talk to the athlete</h3><p>${esc(repText(a,n.support)).replace(/\n/g,"<br>")}</p>`:""}
    ${n.scores&&n.scores.length?`<h3>How their scores have changed</h3><ul>${n.scores.map(x=>`<li><b>${esc(x.m)}</b>: ${esc(VERD_COACH[x.v]||"changed since the start")} <span class="small">(${fmtS(x.from)} to ${fmtS(x.to)})</span></li>`).join("")}</ul><p class="small">Each score is compared only with the athlete's own first score, not with other athletes. Small changes are called "about the same".</p>`:""}
    ${n.moodSum?`<h3>Mood they reported in sessions</h3><p>Average <b>${esc(String(n.moodSum.avg))} out of 5</b> over the last ${esc(String(n.moodSum.n))} session${n.moodSum.n===1?"":"s"}${n.moodSum.trend?", "+esc(n.moodSum.trend):""}.</p>`:""}
    <div class="foot"><b>Shared with the athlete's consent.</b> Confidential; for the named coach only. Not for selection or playing-time decisions, and not to be passed on without the athlete's agreement. Session content is not included${n.scores&&n.scores.length?"":", and neither are assessment scores"}. If you are worried about an athlete's safety, contact the practitioner directly.</div></div>`}
function tSummary(a){
  const c=a.consent;
  if(S.edit&&String(S.edit).startsWith("sheet:")){const sh=db.shares.find(x=>x.id===S.edit.slice(6));if(!sh)return"";
    return `<div class="row noprint" style="margin-bottom:12px"><button class="b" data-onclick="A.print()">Print / save as PDF</button>${S.copy?`<button class="b sec" data-onclick="A.athleteCopy(false)">Coach copy</button>`:`<button class="b sec" data-onclick="A.athleteCopy(true)">Athlete copy</button>`}<button class="b sec" data-onclick="A.tab('summary')">Back</button></div>
    ${S.copy?`<p class="small mute noprint">Give this to the athlete so they know exactly what was shared.</p>`:""}${sheetHTML(a,sh.snap,sh.date,S.copy?{to:sh.to,how:sh.how}:null)}`}
  if(S.edit==="preview"&&S.pending){const p=S.pending,n=snapFor(a,p);const chk=jargonHTML((n.concerns||"")+" "+(n.support||""));
    const asks=SHARE_ITEMS.map(x=>x[0]).filter(k=>rule(c,k)==="ask"),apIn=asks.filter(k=>n[k==="mood"?"moodSum":k]!=null),apOut=asks.filter(k=>!p.ap.includes(k));
    return `<div class="card noprint" style="margin-bottom:14px;border-color:var(--acc)"><div class="hd"><h2>Check before it is logged as shared</h2></div><p class="small mute">This is exactly what ${esc(c.coachName||"the coach")} will read, shared by: ${esc(p.how)}. Once logged, it stays in the share log.</p>
    ${apIn.length?`<p class="small"><span class="tag ok">Athlete approved this time</span> ${apIn.map(k=>esc(itemName(k))).join(", ")}</p>`:""}${apOut.length?`<p class="small mute">Left out because the athlete did not approve them this time: ${apOut.map(k=>esc(itemName(k))).join(", ")}.</p>`:""}
    ${!nameOk(a)&&[n.concerns,n.support,...(n.goals||[])].some(t=>t&&repText(a,t)!==String(t))?`<p class="small"><span class="tag">Name replaced</span> The athlete's name appears in your text. The printed summary shows ${esc(a.uidc)} in its place.</p>`:""}
    <div style="margin-bottom:12px">${chk}</div>
    <label class="small" style="display:flex;gap:8px;align-items:center;margin:0 0 14px"><input type="checkbox" id="seenchk"> The athlete has seen this summary before it goes to the coach</label>
    <div class="row"><button class="b" data-onclick="A.confirmShare()">Confirm and log as shared</button><button class="b sec" data-onclick="A.editShare()">Edit</button></div></div>${sheetHTML(a,n,today())}`}
  const shares=db.shares.filter(x=>x.athleteId===a.id);const p=S.pending||{};
  if(!c||!c.recorded||!c.coach)return `<div class="card"><div class="banner">No coach summary can be made yet. Record the athlete's sharing rules first and choose "Yes, a one-page summary".</div><button class="b" data-onclick="A.tab('record')">Open sharing rules</button></div>`+shareHist(shares)+discCard(a);
  const R=k=>rule(c,k),on=k=>R(k)!=="no",ap=(p.ap||[]),
    apBox=k=>R(k)==="ask"?`<label class="small apb"><input type="checkbox" name="ap_${k}" ${ap.includes(k)?"checked":""}> The athlete approved sharing this in this summary</label>`:"",
    hd=(k,t)=>`<div class="sitem"><div class="row"><b>${t}</b><span style="flex:1"></span><span class="tag ${R(k)==="ask"?"warn":"ok"}">${R(k)==="ask"?"Ask each time":"Agreed"}</span></div>`;
  const sl=scoreLines(a),ml=moodLine(a),allowed=SHARE_ITEMS.filter(([k])=>on(k));
  return `<div class="card"><div class="hd"><h2>One-page summary for ${esc(c.coachName||"the coach")}</h2></div>
  <p class="small mute">${allowed.length?`The athlete agreed to: ${allowed.map(([k,l])=>`<span class="tag ${R(k)==="ask"?"warn":"ok"}">${esc(l)}${R(k)==="ask"?" · ask each time":""}</span>`).join(" ")}`:"The athlete has not agreed to any items yet."} You choose and write what the coach will read. Session notes are never included.</p>
  <form data-onsubmit="A.previewShare(event)">
  ${on("goals")?hd("goals","Goals")+`<p class="small">From the athlete record: ${a.goals.length?a.goals.map(esc).join("; "):'<span class="mute">none entered. Add goals in Record.</span>'}</p>${apBox("goals")}</div>`:""}
  ${on("readiness")?hd("readiness","Readiness to train or compete")+`<select class="i" id="rd" name="readiness" aria-label="Readiness 1 to 5" style="max-width:240px"><option value="">Leave out</option>${[1,2,3,4,5].map(n=>`<option ${String(p.readiness)===String(n)?"selected":""}>${n}</option>`).join("")}</select>${apBox("readiness")}</div>`:""}
  ${on("concerns")?hd("concerns","A specific concern the coach should know")+`<textarea class="i" id="cc" name="concerns" aria-label="Specific concern" data-oninput="A.jg(this,80)">${esc(p.concerns||"")}</textarea><div class="jg" id="jg_concerns">${jargonHTML(p.concerns||"",80)}</div>${apBox("concerns")}</div>`:""}
  ${on("support")?hd("support","How the coach can support or talk to the athlete")+`<textarea class="i" id="sp" name="support" aria-label="How to support" data-oninput="A.jg(this,80)" placeholder="Plain and practical. Offer choices, give the reason, notice effort: e.g. 'Ask which cue she wants before the start; one cue only.'">${esc(p.support||"")}</textarea><div class="jg" id="jg_support">${jargonHTML(p.support||"",80)}</div>${apBox("support")}</div>`:""}
  ${on("scores")?hd("scores","Score changes since their start")+(sl.length?`<p class="small mute" style="margin:4px 0">Tick the measures to include. The coach sees only the direction in plain words, never the numbers.</p><div class="chips">${sl.map(x=>`<label><input type="checkbox" name="sc" value="${esc(x.m)}" ${(p.scores||[]).includes(x.m)?"checked":""}><span>${esc(x.m)}: ${esc(VERD_COACH[x.v])}</span></label>`).join("")}</div>`:`<p class="small mute">No measure has a later score to compare with its first one yet.</p>`)+apBox("scores")+`</div>`:""}
  ${on("mood")?hd("mood","Mood they reported in sessions")+(ml?`<label class="small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="inc_mood" ${p.mood?"checked":""}> Include: average ${ml.avg} out of 5 over the last ${ml.n} session${ml.n===1?"":"s"}${ml.trend?", "+esc(ml.trend):""}</label>`:`<p class="small mute">No mood ratings recorded yet.</p>`)+apBox("mood")+`</div>`:""}
  <label class="l" for="how">How is it being shared?</label><select class="i" id="how" name="how" style="max-width:240px">${["Printed page","PDF","Told in conversation"].map(o=>`<option ${p.how===o?"selected":""}>${o}</option>`).join("")}</select>
  <p style="margin-top:14px"><button class="b">Preview summary</button></p></form></div>`+shareHist(shares)+discCard(a);
}
const DISC_REASONS=[["self","Serious risk of harm to themselves"],["others","Serious risk of harm to someone else"],["child","Concern for a child or someone who cannot protect themselves"],["law","Required by law or a court"],["other","Another reason"]],
 DISC_INFORMED=[["before","Yes, I told them before sharing"],["after","Yes, I told them after sharing"],["not_yet","Not yet"],["no","No, they were not told"]],
 DISC_VIA=["In person","Phone call","Written message","Other"],discLbl=(l,k)=>(l.find(x=>x[0]===k)||[k,k])[1];
function discForm(){const d=S.dd||{},sel=(n,l,cur)=>`<select class="i" name="${n}" id="d_${n}">${l.map(o=>{const v=Array.isArray(o)?o[0]:o,t=Array.isArray(o)?o[1]:o;return `<option value="${esc(v)}" ${cur===v?"selected":""}>${esc(t)}</option>`}).join("")}</select>`;
  return `<form class="item" id="discform" data-onsubmit="A.addDisc(event)" data-oninput="A.discDraft(this)" data-onchange="A.discDraft(this)" style="border-color:var(--warn)"><h3 style="margin:0 0 8px">Record a disclosure</h3>
  <div class="f2"><div><label class="l" for="d_date">Date you shared it</label><input class="i" id="d_date" type="date" name="date" required value="${esc(d.date||today())}"></div><div><label class="l" for="d_reasonType">Reason</label>${sel("reasonType",DISC_REASONS,d.reasonType||"self")}</div>
  <div><label class="l" for="d_toWho">Who you told</label><input class="i" id="d_toWho" name="toWho" required value="${esc(d.toWho||"")}" placeholder="Name"></div><div><label class="l" for="d_role">Their role or organisation</label><input class="i" id="d_role" name="role" required value="${esc(d.role||"")}" placeholder="e.g. parent, doctor, police, safeguarding officer"></div></div>
  <label class="l" for="d_reason" style="margin-top:10px">Why you decided to share</label><textarea class="i" id="d_reason" name="reason" required placeholder="What you saw or heard, and why you judged it necessary to share without consent">${esc(d.reason||"")}</textarea>
  <label class="l" for="d_shared" style="margin-top:10px">What you shared</label><textarea class="i" id="d_shared" name="shared" required placeholder="Only what you actually said or sent">${esc(d.shared||"")}</textarea>
  <div class="f2" style="margin-top:10px"><div><label class="l" for="d_via">How</label>${sel("via",DISC_VIA,d.via||"In person")}</div><div><label class="l" for="d_informed">Did the athlete know?</label>${sel("informed",DISC_INFORMED,d.informed||"not_yet")}</div></div>
  <label class="l" for="d_why" style="margin-top:10px">If the athlete was not told, why <span class="mute small">(needed if you chose No)</span></label><input class="i" id="d_why" name="informedWhy" value="${esc(d.informedWhy||"")}">
  <label class="small" style="display:flex;gap:8px;align-items:center;margin:14px 0"><input type="checkbox" name="own" ${d.own?"checked":""}> This was my own professional decision. Nothing was sent from this app.</label>
  <div class="row"><button class="b">Save record</button><button type="button" class="b sec" data-onclick="A.discOpen(false)">Cancel</button></div></form>`}
function discItem(x){return `<div class="item"><div class="row"><b>${fmt(x.date)}</b><span class="tag warn">${esc(discLbl(DISC_REASONS,x.reasonType))}</span><span style="flex:1"></span><span class="small mute">Recorded ${fmtTs(x.ts)}</span></div>
  <p class="small" style="margin:6px 0 2px"><b>Told:</b> ${esc(x.toWho)} (${esc(x.role)}) · ${esc(x.via)}</p><p class="small" style="margin:2px 0"><b>Why:</b> ${nl2(x.reason)}</p><p class="small" style="margin:2px 0"><b>What was shared:</b> ${nl2(x.shared)}</p>
  <p class="small" style="margin:2px 0"><b>Athlete knew:</b> ${esc(discLbl(DISC_INFORMED,x.informed))}${x.informedWhy?" · "+esc(x.informedWhy):""}</p><p class="small mute" style="margin:2px 0 6px">Decision made by ${esc(x.decidedBy||"the practitioner")}. Nothing was sent from this app.</p>
  ${(x.follow||[]).map(f=>`<div class="anote"><span class="small mute">Follow-up ${fmt(f.date)}</span><br>${nl2(f.text)}</div>`).join("")}
  <details><summary class="small">Add a follow-up note</summary><form data-onsubmit="A.addDiscNote(event,'${x.id}')" style="margin-top:8px"><textarea class="i" name="text" required aria-label="Follow-up note"></textarea><p style="margin:8px 0 0"><button class="b sm">Add note</button></p></form></details></div>`}
function discCard(a){const list=(db.disclosures||[]).filter(x=>x.athleteId===a.id).sort((x,y)=>(y.date+(y.ts||"")).localeCompare(x.date+(x.ts||"")));
  return `<div class="card" style="margin-top:16px"><div class="hd"><h2>Safety disclosures without consent (${list.length})</h2><span style="flex:1"></span>${S.disc?"":`<button class="b sm sec" data-onclick="A.discOpen(true)">Record a disclosure</button>`}</div>
  <p class="small mute" style="margin:0 0 10px">For when you shared something about this athlete without their consent because of a risk of harm. That is your professional decision and duty. This app never sends anything and never decides for you. Write down the facts and your reasons as soon as you can. Entries are kept as written; add a follow-up note to add to or correct one.</p>
  ${S.disc?discForm():""}${list.length?list.map(discItem).join(""):'<p class="small mute">Nothing recorded.</p>'}</div>`}
function shareHist(sh){return `<div class="card" style="margin-top:16px"><h2>Share log (${sh.length})</h2>${sh.length?sh.map(x=>`<div class="item row"><div style="flex:1">${fmt(x.date)} · to ${esc(x.to)} · ${esc(x.how)}<div class="small mute">${x.seen?"Athlete saw it first":x.seen===false?"Not shown to the athlete first":""}${Array.isArray(x.approved)&&x.approved.length?(x.seen!=null?" · ":"")+"approved this time: "+x.approved.map(k=>esc(itemName(k))).join(", "):""}</div></div><button class="b sm sec" data-onclick="A.openShare('${x.id}')">View</button></div>`).join(""):'<span class="mute">Nothing shared yet.</span>'}</div>`}
function tRecord(a){
  const c=a.consent||{fields:{}};const f=c.fields||{};
  return `<div class="g2"><div class="card"><h2>Athlete record</h2><form data-onsubmit="A.saveRecord(event)"><p class="small" style="margin:0 0 10px"><b>UIDC</b> <code class="uidc">${esc(a.uidc||"")}</code> <span class="mute">Given automatically and never changes. Reports use it instead of the name unless the athlete has agreed (see the sharing rules).</span></p><div class="f2"><div><label class="l">Name or code</label><input class="i" name="name" value="${esc(a.name)}" required></div><div><label class="l">Sport</label><input class="i" name="sport" value="${esc(a.sport)}"></div><div><label class="l">Level</label><input class="i" name="level" value="${esc(a.level)}"></div><div><label class="l">Start date</label><input class="i" type="date" name="start" value="${esc(a.start)}"></div></div>
  <fieldset style="margin-top:14px"><legend>Personal details</legend><p class="fhint">Kept only in your encrypted records. Never put in a coach summary or on the athlete screen.</p>${detailFields(a,"r")}</fieldset>
  <label class="l">Why they came (private)</label><textarea class="i" name="presenting">${esc(a.presenting)}</textarea><label class="l">Goals, in the athlete's words (one per line)</label><textarea class="i" name="goals">${esc((a.goals||[]).join("\n"))}</textarea><p style="margin-top:12px"><button class="b">Save record</button></p></form></div>
  <div class="card"><div class="hd"><h2>What may the coach see?</h2></div><form data-onsubmit="A.saveConsent(event)">
  <label class="l">May a coach summary be shared?</label><select class="i" name="coach"><option value="no" ${c.coach?"":"selected"}>No, nothing is shared</option><option value="yes" ${c.coach?"selected":""}>Yes, a one-page summary</option></select>
  <div class="f2"><div><label class="l">Coach's name</label><input class="i" name="coachName" value="${esc(c.coachName||"")}"></div><div><label class="l">Date the athlete agreed</label><input class="i" type="date" name="date" value="${esc(c.date||today())}"></div></div>
  <label class="l">What the athlete agreed to, item by item</label><p class="fhint">"Ask each time" means you confirm the athlete's approval every time you make a summary.</p>
  <div class="rules">${SHARE_ITEMS.map(([k,l])=>`<div class="rrow"><label for="r_${k}">${esc(l)}</label><select class="i" id="r_${k}" name="r_${k}">${[["yes","Share"],["ask","Ask each time"],["no","Never"]].map(([v,t])=>`<option value="${v}" ${rule(c,k)===v?"selected":""}>${t}</option>`).join("")}</select></div>`).join("")}</div>
  <label class="l" for="rname">May the athlete's name appear on printed and PDF reports?</label><select class="i" id="rname" name="rname"><option value="no" ${nameOk(a)?"":"selected"}>No, show their UIDC instead</option><option value="yes" ${nameOk(a)?"selected":""}>Yes, their name may be used</option></select><p class="fhint">Without a yes, every printed summary and athlete copy shows ${esc(a.uidc||"the UIDC")} and any use of their name in the text is replaced.</p>
  <label class="l">How consent was given (private note)</label><input class="i" name="note" value="${esc(c.note||"")}" placeholder="e.g. verbal in session, written form">
  <p class="small mute" style="margin-top:10px">Sharing for safety reasons when an athlete may be at risk is your professional and legal decision, outside this app. Write it in your session note and record it in the share log.</p>
  <button class="b">Save sharing rules</button></form></div></div>
  <div class="card" style="margin-top:16px;border-color:var(--badbg)"><div class="hd"><h2>Delete this athlete</h2></div><p class="small mute">Permanently removes the record, sessions, scores, drafts, share log and safety disclosure records. You will be asked to type the athlete's name.</p><button class="b dng" data-onclick="A.delAthlete()">Delete athlete…</button></div>`;
}
function vPrivacy(){
  const n=k=>db[k].length;
  return `<h1>Privacy &amp; access</h1><p class="sub">What is stored, where, and who can see it.</p>
  <div class="card"><h2>Privacy card</h2><div class="tw"><table><tr><th>Question</th><th>Answer</th></tr>
  <tr><td>Policies</td><td>${LEGAL_DOCS.map(([k,l])=>legalLink(k,l)).join(" · ")}</td></tr>
  <tr><td>Who can sign in?</td><td>Only you, with your email and password (${esc(USER?USER.email:"")}). Athletes, coaches and others have no access.</td></tr>
  <tr><td>Where is the data?</td><td>Encrypted on this device, and the same encrypted copy saved to your account on Supabase servers in Mumbai, India. The server never receives your passcode or anything readable; nobody, including SPPS administrators, can open your records.</td></tr>
  <tr><td>Athlete details</td><td>Each athlete record can hold name or code, sport, level, date of birth or age, organisation, experience, phone, email and address, if you enter them. They stay inside your encrypted records and are never put into a coach summary or on the athlete screen.</td></tr>
  <tr><td>Pop-up alerts</td><td>Chosen separately on each device and kept in that device's own storage, not in your records. Pop-ups are worked out on the device and never contain notes, mood or scores. While your records are locked, a plain list of upcoming alert times and counts stays on the device so reminders can still appear; it holds no names or notes. It is removed when you turn pop-ups off or sign out.</td></tr>
  <tr><td>What is stored?</td><td>${n("athletes")} athlete records, ${n("sessions")} session notes, ${n("assessments")} scores, ${n("shares")} shared summaries, ${Object.keys(db.drafts).length} unsaved drafts.</td></tr>
  <tr><td>What can a coach receive?</td><td>Only the items the athlete agreed to (some only with their approval each time), on a one-page summary you write and preview. Score changes are shown in plain words only. Session notes are never included.</td></tr>
  <tr><td>Encryption</td><td>Always on. Every record is encrypted in your browser with AES-256-GCM using a key made from your records passcode (PBKDF2-SHA-256, 600,000 rounds) before it is stored or uploaded. The key is held in memory only while unlocked; locking clears it.</td></tr>
  <tr><td>Lock</td><td>Records passcode required${db.settings.autoLock?` · locks itself after ${db.settings.autoLock} min idle`:""}. If the passcode is forgotten, records cannot be recovered by anyone. Your sign-in password can be reset by email; your records passcode cannot.</td></tr>
  <tr><td>Sync</td><td>${({saved:"Up to date",saving:"Saving now",offline:"Offline: changes are kept encrypted on this device and upload when you reconnect",error:"Waiting to retry",conflict:"Waiting for your choice between two versions"})[SYNC.state]||"Up to date"}${SYNC.at?" · last saved "+SYNC.at.toLocaleTimeString():""}. Version ${REMOTE_V} on your account.</td></tr>
  
  <tr><td>Questionnaire results</td><td>Only the scores you enter are stored, never questionnaire items. They stay in this record and are never included in a coach summary.</td></tr></table></div></div>
  <div class="card" style="margin-top:16px"><h2>Backups</h2><p class="small mute">Your account keeps the latest version and the 20 before it. Downloaded backups are encrypted with your current passcode and open only with it; restoring one replaces your records on every device. Last backup: <b style="color:var(--ink)">${db.settings.lastBackup?fmt(db.settings.lastBackup):"never"}</b>.</p>
  <div class="row"><button class="b" data-onclick="A.exportAll()">Download a backup</button><label class="b sec" style="cursor:pointer">Restore from a backup…<input type="file" accept=".json,application/json" data-onchange="A.restorePick(this)" hidden></label></div>${restoreCard()}</div>
  <div class="card" style="margin-top:16px"><div class="hd"><h2>Earlier versions</h2><span style="flex:1"></span>${S.history?"":'<button class="b sm sec" data-onclick="A.loadHistory()">Show earlier versions</button>'}</div><p class="small mute">Every save keeps the previous version in your account, so a mistake or an unwanted overwrite can be undone.</p>${historyList()}</div>
  <div class="card" style="margin-top:16px"><h2>Access log (latest ${Math.min(db.log.length,100)})</h2>${db.log.length?`<div class="tw"><table><tr><th>When</th><th>What</th><th>Athlete</th></tr>${db.log.slice(0,100).map(l=>`<tr><td>${new Date(l.ts).toLocaleString()}</td><td>${esc(l.action)}</td><td>${esc(l.athlete)}</td></tr>`).join("")}</table></div>`:'<span class="mute">Empty.</span>'}</div>`;
}
/* ================= Notification centre =================
   Everything here is worked out on this device from your records. Nothing is sent anywhere. Each item has a key
   that includes what triggered it, so a changed follow-up date or a new session brings it back as new. */
const NOTIF_CATS=[["followups","Follow-ups and next steps"],["competitions","Competitions"],["athletes","Athlete flags and birthdays"],["notes","Notes for athletes not yet marked as read"],["housekeeping","Backups, drafts and records"]];
const notifPrefs=()=>Object.assign({followups:true,competitions:true,athletes:true,notes:true,housekeeping:true},db.settings.notif||{});
const nState=k=>{const n=db.notifs&&Object.prototype.hasOwnProperty.call(db.notifs,k)?db.notifs[k]:null;if(n&&n.nst==="snooze"&&(!n.until||n.until<=today()))return null;return n};
const nHidden=n=>!!n&&(n.nst==="done"||n.nst==="snooze");
function buildNotifs(){
  const t=today(),P=notifPrefs(),out=[],add=o=>{if(P[o.cat])out.push(o)},A_=(a,o)=>add(Object.assign({a:a.id},o));
  db.athletes.forEach(a=>{
    const ss=sess(a.id),ls=ss[ss.length-1],nm=a.name;
    apAth(a.id).filter(q=>q.st==="booked").forEach(q=>{const d=days(t,q.date),b={cat:"followups",tab:"appts",w:q.date},wh=q.apTime?fmtST(q.date,q.apTime):fmtS(q.date);
      if(d<0)A_(a,{...b,key:`ap:${q.id}:${q.date}:over`,lvl:"warn",title:`Appointment needs an outcome: ${nm}`,detail:`Was ${wh}. Mark it attended, moved or not attended.`});
      else if(d===0)A_(a,{...b,key:`ap:${q.id}:${q.date}:today`,lvl:"warn",title:`Appointment today: ${nm}`,detail:wh+(q.apTime?"":" · time to be fixed")});
      else if(d<=3)A_(a,{...b,key:`ap:${q.id}:${q.date}:soon`,lvl:"info",title:`Appointment ${d===1?"tomorrow":"in "+d+" days"}: ${nm}`,detail:wh})});
    {const nr=needsRebook().find(n=>n.a.id===a.id);if(nr&&nr.days>=(+db.settings.checkDays||3))A_(a,{cat:"followups",tab:"appts",w:nr.last.date,key:`rb:${nr.last.id}`,lvl:"warn",title:`Check in: ${nm}`,detail:`Nothing booked since the appointment on ${fmtS(nr.last.date)} that ${nr.last.st==="noshow"?"was not attended":"was cancelled"}.`})}
    comps(a.id).forEach(c=>{const b={cat:"competitions",tab:"comps",w:c.date};
      if(cLive(c,t)){const raw=days(t,c.date),dd=Math.max(0,raw);
        if(dd<=7&&!c.plan)A_(a,{...b,key:`cp:${c.id}:noplan`,lvl:c.priority==="A"?"bad":"warn",title:`No plan yet: ${c.name}`,detail:`${nm} · ${cStat(c)}`});
        if(dd<=7&&c.plan&&c.plan.readiness&&c.plan.readiness<=2)A_(a,{...b,key:`cp:${c.id}:ready:${c.plan.readiness}`,lvl:"bad",title:`Low readiness before ${c.name}`,detail:`${nm} · readiness ${c.plan.readiness}/5 · ${cStat(c)}`});
        if(cOn(c,t)||raw===1)A_(a,{...b,key:`cp:${c.id}:go:${t}`,lvl:"info",title:cOn(c,t)?`In progress: ${c.name}`:`Tomorrow: ${c.name}`,detail:nm})}
      if(cEnd(c)<t&&!c.review&&days(cEnd(c),t)<=30)A_(a,{...b,key:`cp:${c.id}:review`,lvl:"info",title:`Review pending: ${c.name}`,detail:`${nm} · ended ${fmt(cEnd(c))}`})});
    const at={cat:"athletes",tab:"overview"};
    if(!ls){if(a.start&&days(a.start,t)>=7)A_(a,{...at,key:`stale:${a.id}:none`,lvl:"info",w:a.start,title:`No session yet: ${nm}`,detail:`Record started ${fmt(a.start)}`})}
    else if(days(ls.date,t)>db.settings.staleDays)A_(a,{...at,key:`stale:${a.id}:${ls.id}`,lvl:"warn",w:ls.date,title:`Not seen for ${days(ls.date,t)} days: ${nm}`,detail:`Last session ${fmt(ls.date)}`});
    const ms=ss.filter(x=>x.mood),m=ms[ms.length-1],pm=ms[ms.length-2];
    if(m){if(m.mood<=db.settings.moodLow)A_(a,{...at,key:`mood:${m.id}:low`,lvl:"bad",w:m.date,title:`Low mood rating: ${nm}`,detail:`${m.mood}/5 at the session on ${fmt(m.date)}`});
      else if(pm&&pm.mood-m.mood>=2)A_(a,{...at,key:`mood:${m.id}:drop`,lvl:"warn",w:m.date,title:`Mood dropped: ${nm}`,detail:`${pm.mood} to ${m.mood} out of 5`})}
    Object.entries(seriesBy(a.id)).forEach(([n,l])=>{const c=change(l);if(c&&c.verdict==="worse")A_(a,{...at,key:`worse:${a.id}:${n}:${c.last.id||c.last.date}`,lvl:"warn",w:c.last.date,title:`${n} is below baseline: ${nm}`,detail:`${c.base.score} to ${c.last.score}`})});
    if(a.dob){const md=a.dob.slice(5),k=[0,1,2,3].find(i=>addDays(t,i).slice(5)===md);
      if(k!==undefined){const yr=addDays(t,k).slice(0,4);A_(a,{...at,key:`bd:${a.id}:${yr}`,lvl:"info",w:addDays(t,k),title:`Birthday ${k===0?"today":k===1?"tomorrow":"in "+k+" days"}: ${nm}`,detail:`Turns ${+yr-+a.dob.slice(0,4)}`})}}
    ss.filter(x=>x.athleteNote&&x.athleteNote.trim()&&!x.readOn&&days(x.date,t)>=3).forEach(x=>A_(a,{cat:"notes",tab:"sessions",key:`note:${x.id}`,lvl:"info",w:x.date,title:`Note not marked as read: ${nm}`,detail:`From the session on ${fmt(x.date)}`}))});
  const hk={cat:"housekeeping"};
  if(db.athletes.length){const lb=db.settings.lastBackup,age=lb?days(lb,t):null;
    if(age===null)add({...hk,key:"bk:never",lvl:"info",view:"settings",title:"No backup downloaded yet",detail:"Your account keeps the latest 20 versions. A downloaded copy is a second safety net."});
    else if(age>30)add({...hk,key:`bk:${lb}`,lvl:age>90?"warn":"info",view:"settings",title:`Last backup was ${age} days ago`,detail:"Download a fresh encrypted backup in Settings."})}
  Object.entries(db.drafts||{}).forEach(([id,d])=>{const a=ath(id);if(a&&d&&d.ts&&days(String(d.ts).slice(0,10),t)>=1)add({...hk,key:`dr:${id}:${d.ts}`,lvl:"info",a:id,tab:"sessions",w:String(d.ts).slice(0,10),title:`Unsaved session draft: ${a.name}`,detail:`Started ${fmtTs(d.ts)}`})});
  (db.disclosures||[]).filter(x=>!(x.follow||[]).length&&days(x.date,t)>=7&&ath(x.athleteId)).forEach(x=>add({...hk,key:`disc:${x.id}`,lvl:"info",a:x.athleteId,tab:"summary",w:x.date,title:"A safety disclosure record has no follow-up note",detail:`${ath(x.athleteId).name} · recorded ${fmt(x.date)}`}));
  const L={bad:0,warn:1,info:2};return out.sort((x,y)=>L[x.lvl]-L[y.lvl]||(x.w||"").localeCompare(y.w||""))}
const notifCount=()=>buildNotifs().filter(x=>x.lvl!=="info"&&!nState(x.key)).length;
function nGC(){const keys=new Set(buildNotifs().map(x=>x.key)),cut=addDays(today(),-30);let ch=false;
  Object.keys(db.notifs||{}).forEach(k=>{const n=db.notifs[k];if(!keys.has(k)&&(!n||!n.date||n.date<cut)){delete db.notifs[k];ch=true}});if(ch)save()}
/* ================= Pop-up alerts (this device only) =================
   These choices live in this browser's own storage, not in your encrypted records, so a phone and a laptop each choose for themselves.
   Pop-ups are worked out and shown on this device while SPPS is open or running in the background. Nothing is sent to a server unless you opt in to reminders when closed (see wpSync below).
   So that reminders still appear while your records are locked, a plain list of upcoming alert times and counts is kept on this device.
   It holds no names, notes, scores or athlete ids. Names are shown only while SPPS is unlocked and you have ticked the box. */
const AL_CFG="spps-alerts",AL_SCH="spps-alerts-sched",AL_FIRED="spps-alerts-fired";let GOAFTER=null;
const alRead=(k,d)=>{try{const v=JSON.parse(localStorage.getItem(k)||"null");return v&&typeof v==="object"?v:d}catch(e){return d}};
const alWrite=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
const alSup=()=>"Notification" in window,alPerm=()=>alSup()?Notification.permission:"unsupported";
function alCfg(){const o=alRead(AL_CFG,{}),t=v=>typeof v==="string"&&TIME_RE.test(v)?v:"",L=[-1,0,5,10,15,30,60];
  return {on:o.on===true,bg:o.bg===true,names:o.names===true,lead:L.includes(+o.lead)&&o.lead!==""&&o.lead!=null?+o.lead:15,morning:"morning" in o?t(o.morning):"08:00",eve:t(o.eve),pend:"pend" in o?t(o.pend):"17:00"}}
const alSet=p=>alWrite(AL_CFG,Object.assign(alCfg(),p));
function alClear(keepCfg){try{localStorage.removeItem(AL_SCH);localStorage.removeItem(AL_FIRED);if(!keepCfg)localStorage.removeItem(AL_CFG)}catch(e){}}
const alAt=(d,t)=>new Date(d+"T"+t+":00").getTime(),alN=(k,w)=>k+" "+w+(k===1?"":"s");
/* What is on one day, from the records. Follow-ups switched off in the notification centre are left out here too. */
function alDay(d){const P=notifPrefs(),st=P.followups?apLive():[],
  timed=st.filter(q=>q.date===d&&q.apTime).sort(apSort);
  return {st,timed,untimed:st.filter(q=>q.date===d&&!q.apTime),over:st.filter(q=>q.date<d),cc:P.competitions?db.comps.filter(c=>ath(c.athleteId)&&c.date<=d&&cEnd(c)>=d):[]}}
function alBrief(x,withOver,names){const b=[];
  if(x.timed.length)b.push(names?x.timed.slice(0,4).map(s=>tmS(s.apTime)+" "+ath(s.athleteId).name).join("; ")+(x.timed.length>4?" and "+(x.timed.length-4)+" more":""):alN(x.timed.length,"session")+", first at "+tmS(x.timed[0].apTime));
  if(x.untimed.length)b.push(alN(x.untimed.length,"appointment")+" with no time yet");
  if(x.cc.length)b.push(alN(x.cc.length,"competition"));
  if(withOver&&x.over.length)b.push(alN(x.over.length,"overdue action"));
  return b.join(" · ")}
/* Every alert that could fire for today and tomorrow. Needs the records to be open. */
function alItems(span){const C=alCfg(),t=today(),out=[],H=36e5,M=6e4;
  Array.from({length:(span||1)+1},(_,i)=>addDays(t,i)).forEach(d=>{const x=alDay(d),nx=alDay(addDays(d,1));
    if(C.morning&&(x.timed.length+x.untimed.length+x.cc.length+(d===t?x.over.length:0)))
      out.push({key:`m:${d}`,at:alAt(d,C.morning),grace:6*H,kind:"briefing",go:"home",title:"Today in SPPS",body:alBrief(x,d===t,C.names),gt:"Today in SPPS",gb:alBrief(x,d===t,false)});
    if(C.eve&&(nx.timed.length+nx.untimed.length+nx.cc.length))
      out.push({key:`e:${d}`,at:alAt(d,C.eve),grace:4*H,kind:"preview",go:"home",title:"Tomorrow in SPPS",body:alBrief(nx,false,C.names),gt:"Tomorrow in SPPS",gb:alBrief(nx,false,false)});
    if(C.lead>=0)x.timed.forEach(s=>{if(nHidden(nState(`ap:${s.id}:${s.date}:today`)))return;
      const ti=C.lead?"Session in "+C.lead+" minutes":"Session starting now",g="Starts at "+tmS(s.apTime)+". Open SPPS for details.";
      out.push({key:`r:${s.id}:${d}:${s.apTime}:${C.lead}`,at:alAt(d,s.apTime)-C.lead*M,grace:(C.lead+5)*M,kind:"session",go:"home",title:ti,body:C.names?ath(s.athleteId).name+" · "+tmS(s.apTime):g,gt:ti,gb:g})});
    if(C.pend&&d<=addDays(t,1)){const pd=x.st.filter(q=>q.date<=d),ov=pd.filter(q=>q.date<d).length;
      if(pd.length){const g=alN(pd.length,"pending action")+(ov?", "+ov+" overdue":""),nm=[...new Set(pd.map(s=>ath(s.athleteId).name))];
        out.push({key:`p:${d}`,at:alAt(d,C.pend),grace:3*H,kind:"pending",go:"notifs",title:"Pending actions",body:C.names?g+" · "+nm.slice(0,3).join(", ")+(nm.length>3?" and "+(nm.length-3)+" more":""):g,gt:"Pending actions",gb:g})}}});
  return out}
/* While locked, only the plain list kept on this device is available. Check its shape before trusting it. */
function alLoad(){const o=alRead(AL_SCH,{}),a=Array.isArray(o.items)?o.items:[];
  return a.filter(x=>x&&typeof x.key==="string"&&Number.isFinite(x.at)&&Number.isFinite(x.grace)&&typeof x.title==="string"&&typeof x.body==="string").slice(0,200).map(x=>({key:x.key.slice(0,120),at:x.at,grace:x.grace,kind:String(x.kind||"").slice(0,12),go:x.go==="notifs"?"notifs":"home",title:x.title.slice(0,80),body:x.body.slice(0,240)}))}
async function alShow(x){const opt={body:x.body||"",tag:x.key,icon:"icons/icon-192.png",data:{go:x.go||"home"}};
  if(alPerm()==="granted"){try{const reg=navigator.serviceWorker&&await navigator.serviceWorker.getRegistration();
    if(reg&&reg.showNotification)await reg.showNotification(x.title,opt);else new Notification(x.title,opt);return true}catch(e){}}
  if(document.visibilityState==="visible")toast(x.title+(x.body?". "+x.body:""));return false}
function alTick(){const C=alCfg();if(!C.on)return;let items;
  if(VAULT){try{items=alItems()}catch(e){return}
    alWrite(AL_SCH,{ts:Date.now(),items:items.map(x=>({key:x.key,at:x.at,grace:x.grace,kind:x.kind,go:x.go,title:x.gt,body:x.gb}))})}
  else items=alLoad();
  if(VAULT)wpSync();
  const now=Date.now(),F=alRead(AL_FIRED,{});let ch=false;
  items.filter(x=>x.at<=now&&now<=x.at+x.grace&&!F[x.key]).forEach(x=>{F[x.key]=now;ch=true;alShow(x)});
  Object.keys(F).forEach(k=>{if(now-F[k]>3*864e5){delete F[k];ch=true}});if(ch)alWrite(AL_FIRED,F)}
/* After turning on or changing times: treat what is already due as seen, so nothing pops up in a burst. */
function alSeed(){if(!VAULT)return;const F=alRead(AL_FIRED,{}),now=Date.now();try{alItems().forEach(x=>{if(x.at<=now&&now<=x.at+x.grace)F[x.key]=now})}catch(e){}alWrite(AL_FIRED,F)}
/* Tapping a pop-up opens SPPS on Today or the notification centre. If records are locked it waits until they are unlocked. */
function alOpen(go){go=go==="notifs"?"notifs":"home";if(VAULT&&S.unlocked)A.go(go);else GOAFTER=go}
/* ================= Reminders when SPPS is closed (opt in, this device) =================
   A browser can only show a pop-up while SPPS is closed if a push service wakes it. So, once switched on, this device
   uploads a short list of upcoming reminder times with the same names-free text as the pop-ups ("Session in 15 minutes").
   The server never receives names, notes, scores or athlete ids, and each reminder is delivered through the browser's push service. */
const WP_HASH="spps-wp-hash";
const wpSup=()=>!!DATA&&"serviceWorker" in navigator&&"PushManager" in window&&alSup();
const wpBytes=b=>{const p="=".repeat((4-b.length%4)%4),r=atob((b+p).replace(/-/g,"+").replace(/_/g,"/"));return Uint8Array.from(r,c=>c.charCodeAt(0))};
const wpReady=()=>Promise.race([navigator.serviceWorker.ready,new Promise((_,j)=>setTimeout(()=>j(new Error("sw_timeout")),5000))]);
async function wpSub(make){const reg=await wpReady();let sub=await reg.pushManager.getSubscription();
  if(!sub&&make){const key=await DATA.reminders.publicKey();if(!key)throw new Error("not_ready");
    try{sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:wpBytes(key)})}
    catch(e){const old=await reg.pushManager.getSubscription();if(old)await old.unsubscribe();sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:wpBytes(key)})}
    const j=sub.toJSON(),r=await DATA.reminders.register(j.endpoint,j.keys.p256dh,j.keys.auth);if(r.error)throw r.error}
  return sub}
/* The list to upload: the next 7 days of the same alerts this device would show, with no names. */
function wpItems(){const now=Date.now();return alItems(7).filter(x=>x.at+x.grace>now).slice(0,300).map(x=>({key:x.key,at:x.at,grace:Math.round(x.grace/1000),title:x.gt,body:x.gb,go:x.go}))}
let wpBusy=false;
async function wpSync(force,extra){const C=alCfg();if(!C.on||!C.bg||!VAULT||!USER||!wpSup()||alPerm()!=="granted"||wpBusy)return false;
  let items;try{items=wpItems()}catch(e){return false}
  const h=JSON.stringify(items.map(x=>[x.key,x.at,x.title,x.body])),prev=alRead(WP_HASH,{});
  if(!force&&!extra&&prev.h===h&&Date.now()-(prev.t||0)<6*36e5)return true;
  wpBusy=true;
  try{let sub=await wpSub(true);const r=await DATA.reminders.sync(sub.endpoint,items.concat(extra||[]));
    if(r.error&&/not_subscribed/.test(r.error.message||"")){try{await sub.unsubscribe()}catch(e){}sub=await wpSub(true);const r2=await DATA.reminders.sync(sub.endpoint,items.concat(extra||[]));if(r2.error)throw r2.error}
    else if(r.error)throw r.error;
    alWrite(WP_HASH,{h,t:Date.now()});return true}
  catch(e){return false}finally{wpBusy=false}}
const wpOffSafe=()=>Promise.race([wpOff(),new Promise(r=>setTimeout(r,6000))]);
async function wpOff(){try{const sub=await wpSub(false);if(sub){try{await DATA.reminders.unregister(sub.endpoint)}catch(e){}try{await sub.unsubscribe()}catch(e){}}}catch(e){}
  try{localStorage.removeItem(WP_HASH)}catch(e){}}
const wpBlock=C=>{if(!wpSup()||!USER)return "";
  return `<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)"><h3 style="margin:0 0 6px">When SPPS is closed</h3>
  ${C.bg?`<p class="small"><span class="tag ok">On</span> Reminders reach this device even when SPPS is closed.</p><div class="row"><button type="button" class="b sec" data-onclick="A.wpTest()">Send a closed-app test</button><button type="button" class="b sec" data-onclick="A.wpOff()">Turn off</button></div>`
  :`<p class="small mute">Pop-ups only appear while SPPS is open. You can also have reminders reach this device when SPPS is closed.</p><button type="button" class="b sec" data-onclick="A.wpOn()">Turn on reminders when closed</button>`}
  <details class="ivd" style="margin-top:10px"><summary>What is kept on the server</summary><div class="small mute" style="margin-top:8px">
  <p>To send a reminder while SPPS is closed, a list of upcoming reminder times with short generic text, such as "Session in 15 minutes" or "3 sessions, first at 09:00", is kept on the server for this device. It never holds names, notes, scores or athlete ids, and names never appear in these reminders, even if you show names in pop-ups.</p>
  <p>Each reminder is delivered through your browser's push service (Google, Apple or Mozilla). Turning this off, signing out or deleting your account deletes the list.</p>
  <p>The list is refreshed whenever SPPS is open and unlocked on this device. A change made on another device reaches this device's reminders only after you open SPPS here.</p></div></details></div>`};
function alCard(){const C=alCfg(),p=alPerm(),live=C.on&&p==="granted",ios=/iphone|ipad|ipod/i.test(navigator.userAgent),
  msg=p==="unsupported"?(ios&&!standalone()?"On iPhone and iPad, first add SPPS to your Home Screen (Share, then Add to Home Screen), open it from there, and come back here.":"This browser cannot show pop-ups. SPPS will show a message on screen instead while it is open."):p==="denied"?"Pop-ups are blocked for SPPS in this browser. Allow notifications for this site in your browser or phone settings, then come back here.":"",
  tf=(n,l,v,h)=>`<div><label class="l" for="al-${n}">${l}</label><input class="i" id="al-${n}" type="time" name="${n}" value="${esc(v)}" style="max-width:150px"><span class="small mute" style="display:block;margin-top:4px">${h}</span></div>`;
  return `<div class="card" style="margin-bottom:16px"><h2>Pop-up alerts on this device</h2>
  <p class="small mute">Pop-ups for today's sessions, session reminders and pending actions. Each device is set up on its own. A follow-up with a time counts as a scheduled session.</p>
  ${msg?`<p class="small">${esc(msg)}</p>`:""}
  ${live?`<p class="small"><span class="tag ok">On</span> for this device.</p>
  <form data-onsubmit="A.alSave(event)"><div class="f2">${tf("morning","Today's sessions, each morning at",C.morning,"Empty turns it off.")}${tf("eve","Tomorrow's sessions, each evening at",C.eve,"Empty turns it off.")}
  <div><label class="l" for="al-lead">Session reminder</label><select class="i" id="al-lead" name="lead" style="max-width:220px">${[[-1,"Off"],[0,"At the start time"],[5,"5 minutes before"],[10,"10 minutes before"],[15,"15 minutes before"],[30,"30 minutes before"],[60,"1 hour before"]].map(([v,l])=>`<option value="${v}" ${C.lead===v?"selected":""}>${l}</option>`).join("")}</select><span class="small mute" style="display:block;margin-top:4px">For follow-ups that have a time.</span></div>
  ${tf("pend","Pending actions, each day at",C.pend,"Open next steps, including those past their date. Empty turns it off.")}</div>
  <label class="small" style="display:flex;gap:10px;align-items:flex-start;margin:12px 0"><input type="checkbox" name="names" ${C.names?"checked":""} style="margin-top:3px"><span>Show athlete names in pop-ups. Pop-ups can appear on a locked screen, so by default they show only times and counts.</span></label>
  <div class="row"><button class="b">Save</button><button type="button" class="b sec" data-onclick="A.alTest()">Send a test pop-up</button><button type="button" class="b sec" data-onclick="A.alOff()">Turn off</button></div></form>${wpBlock(C)}`
  :`${C.on?`<p class="small"><button class="b sm sec" data-onclick="A.alOff()">Turn off</button></p>`:p==="unsupported"||p==="denied"?"":`<p style="margin:12px 0 0"><button class="b" data-onclick="A.alOn()">Turn on pop-ups</button></p>`}`}
  <details class="more" style="margin-top:14px"><summary>How it works and its limits</summary><div class="small mute" style="margin-top:8px">
  <p>By default everything is worked out on this device and nothing is sent to a server. Pop-ups never show notes, mood or scores.</p>
  <p>Pop-ups appear while SPPS is open on this device, as the installed app or in a browser tab, including in the background. If SPPS is fully closed or the phone has put it to sleep, nothing can appear unless you turn on reminders when closed. Opening it again shows anything still current.</p>
  <p>While your records are locked, reminders still appear, using a plain list of times and counts kept on this device. It holds no names, notes or scores, and names show only while SPPS is unlocked.</p>
  <p>Reminders when SPPS is fully closed are optional. They need a push service and keep a names-free list of reminder times on the server, as described above.</p></div></details></div>`}
function vNotifs(){
  const all=buildNotifs(),f=S.nf||"all",cat=Object.fromEntries(NOTIF_CATS),list=all.filter(x=>f==="all"||x.cat===f),act=[],hid=[];
  list.forEach(x=>{const n=nState(x.key);(nHidden(n)?hid:act).push({...x,n})});
  const unread=all.filter(x=>!nState(x.key)).length,G=[["bad","Urgent"],["warn","Today and soon"],["info","Good to know"]];
  const item=(x,hidden)=>`<div class="nit ${x.lvl}${!x.n?" new":""}"><span class="ndot" aria-hidden="true"></span><div class="ntx"><b>${esc(x.title)}</b>${!x.n?'<span class="sr-only"> (new)</span>':""}<span class="small mute">${esc(x.detail||"")}</span><span class="tag" style="align-self:flex-start">${esc(cat[x.cat]||"")}</span>${hidden&&x.n.nst==="snooze"?`<span class="small mute">Snoozed until ${fmt(x.n.until)}</span>`:""}</div>
   <div class="nact" data-k="${esc(x.key)}">${hidden?`<button class="b sm sec" data-onclick="A.nRestore(this.parentNode.dataset.k)">Restore</button>`:`<button class="b sm" data-onclick="A.nOpen(this.parentNode.dataset.k)">Open</button><button class="b sm sec" data-onclick="A.nSnooze(this.parentNode.dataset.k,1)">Snooze 1 day</button><button class="b sm sec" data-onclick="A.nSnooze(this.parentNode.dataset.k,7)">1 week</button><button class="b sm sec" data-onclick="A.nDismiss(this.parentNode.dataset.k)">Dismiss</button>`}</div></div>`;
  return `<h1>Notifications</h1><p class="sub">${unread?unread+" new":"Nothing new"} · worked out from your records on this device. Nothing is sent anywhere.</p>
  <p class="small mute noprint" style="margin:-8px 0 14px">Pop-ups on this device: ${alCfg().on&&alPerm()==="granted"?"on":"off"} · <a href="#" data-onclick="A.go('settings');return false">Set up pop-ups</a></p>
  <div class="row noprint" style="margin-bottom:14px"><select class="i" style="max-width:300px" aria-label="Show" data-onchange="A.nFilter(this.value)"><option value="all">Everything</option>${NOTIF_CATS.map(([k,l])=>`<option value="${k}" ${f===k?"selected":""}>${esc(l)}</option>`).join("")}</select>${unread?`<button class="b sec" data-onclick="A.nReadAll()">Mark all as read</button>`:""}<span style="flex:1"></span><button class="b sm sec" data-onclick="A.go('settings')">Choose what appears</button></div>
  ${act.length?G.map(([l,h])=>{const g=act.filter(x=>x.lvl===l);return g.length?`<div class="card" style="margin-bottom:14px"><div class="hd"><h2>${h} (${g.length})</h2></div><div class="nlist">${g.map(x=>item(x,false)).join("")}</div></div>`:""}).join(""):`<div class="card"><div class="caught">${ic("check",'style="color:var(--ok)"')}<div><b>All caught up.</b><p class="mute small" style="margin:0">Follow-ups, competitions, athlete flags, unread notes and housekeeping show here when they need you.</p></div></div></div>`}
  ${hid.length?`<details class="more"><summary>Dismissed or snoozed (${hid.length})</summary><div class="card" style="margin-top:8px"><div class="nlist">${hid.map(x=>item(x,true)).join("")}</div></div></details>`:""}`}
function vSettings(){
  const s=db.settings;
  return `<h1>Settings</h1><p class="sub">Your account, name, flag rules, appearance and security.</p>
  <div class="card" style="margin-bottom:16px"><h2>Account</h2><p class="small">Signed in as <b>${esc(USER?USER.email:"")}</b></p><form data-onsubmit="A.changeLogin(event)"><div class="f2"><div><label class="l" for="lp">New sign-in password</label><input class="i" id="lp" name="lp" type="password" autocomplete="new-password"></div><div><label class="l" for="lp2">Type it again</label><input class="i" id="lp2" name="lp2" type="password" autocomplete="new-password"></div></div><div class="row" style="margin-top:12px"><button class="b sec">Change sign-in password</button><button type="button" class="b sec" data-onclick="A.signOut()">Sign out of this device</button></div></form></div>
  ${alCard()}
  <div class="card" style="margin-bottom:16px"><h2>Notifications</h2><p class="small mute">Choose what appears in the notification centre. Urgent follow-ups and low mood ratings are also shown on Today.</p><form data-onsubmit="A.saveNotifPrefs(event)">${NOTIF_CATS.map(([k,l])=>`<label class="small" style="display:flex;gap:10px;align-items:center;margin:8px 0"><input type="checkbox" name="${k}" ${notifPrefs()[k]?"checked":""}> ${esc(l)}</label>`).join("")}<p style="margin:12px 0 0"><button class="b">Save choices</button></p></form></div>
  <div class="card"><form data-onsubmit="A.saveSettings(event)"><div class="f2"><div><label class="l">Your name (shown on coach summaries)</label><input class="i" name="practitioner" value="${esc(s.practitioner)}"></div><div><label class="l">Flag if no session for (days)</label><input class="i" type="number" name="staleDays" value="${s.staleDays}" min="1"></div><div><label class="l">Flag if mood rating is at or below</label><input class="i" type="number" name="moodLow" value="${s.moodLow}" min="1" max="5"></div><div><label class="l">Call a change real from (%)</label><input class="i" type="number" name="changePct" value="${s.changePct}" min="1"></div><div><label class="l">Auto-lock after idle (minutes, 0 = off)</label><input class="i" type="number" name="autoLock" value="${s.autoLock}" min="0"></div><div><label class="l">Default appointment length</label><select class="i" name="sessionLen">${[30,45,60,90].map(v=>`<option value="${v}" ${(+s.sessionLen||60)===v?"selected":""}>${v} minutes</option>`).join("")}</select></div><div><label class="l">Check in when nothing is rebooked after</label><select class="i" name="checkDays">${[1,3,5,7].map(v=>`<option value="${v}" ${(+s.checkDays||3)===v?"selected":""}>${v} day${v>1?"s":""}</option>`).join("")}</select></div><div><label class="l">Theme</label><select class="i" name="theme">${[["dark","Dark"],["light","Light"],["pink","Pink"],["system","Match this device"]].map(([v,l])=>`<option value="${v}" ${themePref()===v?"selected":""}>${l}</option>`).join("")}</select></div></div>
  <div style="height:14px"></div><button class="b">Save</button></form></div>
  ${ivManage()}
  <div class="card" style="margin-top:16px"><h2>Records passcode</h2><p class="small mute">This passcode encrypts your records and is never sent anywhere. It is separate from your sign-in password. Changing it re-encrypts everything; your other devices will ask for the new one.</p><form data-onsubmit="A.setPass(event)"><div class="f2"><div><label class="l" for="cp">Current passcode</label><input class="i" id="cp" type="password" autocomplete="current-password"></div><div><label class="l" for="np">New passcode</label><input class="i" id="np" type="password" autocomplete="new-password"></div><div><label class="l" for="np2">Type it again</label><input class="i" id="np2" type="password" autocomplete="new-password"></div></div><p class="row" style="margin-top:12px"><button class="b">Change passcode</button></p></form><p class="small mute">At least 8 characters. Write it down somewhere safe: it cannot be reset or recovered.</p></div>
  <div class="card" style="margin-top:16px"><h2>Data</h2><div class="row"><button class="b sec" data-onclick="A.exportAll()">Download backup</button><button class="b dng" data-onclick="A.deleteAccount()">Delete account and all records…</button></div></div>
  <div class="card" style="margin-top:16px"><h2>Install on this device</h2>${standalone()?'<p class="small"><span class="tag ok">Installed</span> SPPS opens from your home screen or app list and works offline.</p>':installEvt?'<p class="small mute">Install SPPS to open it like an app, use it offline, and help the browser keep your records safe.</p><button class="b" data-onclick="A.install()">Install SPPS</button>':`<p class="small mute">${/iphone|ipad|ipod/i.test(navigator.userAgent)?"In Safari, tap Share, then Add to Home Screen.":"Use your browser menu and choose Install app or Add to Home screen."} Installed, SPPS works offline and the browser is less likely to clear your records.</p>`}</div>
  <div class="card" style="margin-top:16px"><h2>Legal</h2><p class="small">${LEGAL_DOCS.map(([k,l])=>legalLink(k,l)).join(" · ")}</p><p class="small mute" style="margin:0">You agreed to version ${esc(USER&&USER.meta&&USER.meta.legal_version||"")}${USER&&USER.meta&&USER.meta.legal_accepted_at?" on "+new Date(USER.meta.legal_accepted_at).toLocaleDateString():""}. SPPS is a record-keeping tool; it does not diagnose or give clinical advice and is not an emergency service.</p></div>
  <p class="small mute" style="margin-top:16px">SPPS Block 1 · trial version ${APP_VERSION} · end-to-end encrypted</p>`;
}
/* Theme: a per-device preference kept outside the encrypted record, so the lock screen follows it too */
const THEME_KEY="spps_theme",THEME_BACK="spps_theme_back";
const mqLight=window.matchMedia?matchMedia("(prefers-color-scheme: light)"):null;
const themePref=()=>{let p=null;try{p=localStorage.getItem(THEME_KEY)}catch(e){}return p||db.settings.theme||"dark"};
const resolvedTheme=()=>{const p=themePref();return p==="system"?(mqLight&&mqLight.matches?"light":"dark"):(p==="light"||p==="pink"?p:"dark")};
function applyTheme(animate){const r=document.documentElement,th=resolvedTheme();
  if(animate&&!(window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches)){r.classList.add("theming");clearTimeout(applyTheme.t);applyTheme.t=setTimeout(()=>r.classList.remove("theming"),400)}
  r.dataset.theme=th;const m=document.querySelector("meta[name=theme-color]");if(m)m.content=th==="pink"?"#fdf1f4":th==="light"?"#f2f5f9":"#0B2555";
  document.querySelectorAll(".tt").forEach(b=>{b.setAttribute("aria-checked",String(th==="dark"));b.title=th==="dark"?"Switch to light theme":"Switch to dark theme"});
  document.querySelectorAll(".ft").forEach(b=>{b.setAttribute("aria-pressed",String(th==="pink"));b.title=th==="pink"?"Leave the pink theme":"Pink theme"})}
const toggleBtn=()=>{const dk=resolvedTheme()==="dark";return `<button type="button" class="tt noprint" role="switch" aria-checked="${dk}" aria-label="Dark theme" title="${dk?"Switch to light theme":"Switch to dark theme"}" data-onclick="A.toggleTheme()"><span class="ts">${ic("sun")}</span><span class="tm">${ic("moon")}</span></button>`};
const themeBtn=()=>`<span class="thm">${toggleBtn()}${flamingoBtn()}</span>`;
const flamingoBtn=()=>{const pk=resolvedTheme()==="pink";return `<button type="button" class="ft noprint" aria-pressed="${pk}" aria-label="Pink theme" title="${pk?"Leave the pink theme":"Pink theme"}" data-onclick="A.flamingo()"><span aria-hidden="true">🦩</span></button>`};
if(mqLight){const f=()=>{if(themePref()==="system")applyTheme(true)};mqLight.addEventListener?mqLight.addEventListener("change",f):mqLight.addListener(f)}
const legalData=()=>({legal_version:LEGAL_VERSION,legal_accepted_at:new Date().toISOString()});
const legalOk=()=>!!(USER&&USER.meta&&USER.meta.legal_version===LEGAL_VERSION);
const LEGAL_DOCS=[["terms","Terms of Use"],["privacy","Privacy Policy"],["clinical-disclaimer","Clinical Disclaimer"]];
const legalLink=(k,l)=>`<a href="/legal/${k}.html" target="_blank" rel="noopener">${l}</a>`;
const legalLinks=()=>`<p class="small mute" style="text-align:center;margin:14px 0 0">${LEGAL_DOCS.map(([k,l])=>legalLink(k,l)).join(" · ")}</p>`;
const agreeBox=()=>`<label class="small" style="display:flex;gap:8px;align-items:flex-start;margin:14px 0 0"><input type="checkbox" name="agree" style="margin-top:3px"> <span>I understand SPPS is a trial version, offered in India. I am 18 or older and agree to the ${legalLink("terms","Terms of Use")}, and I have read the ${legalLink("privacy","Privacy Policy")} and the ${legalLink("clinical-disclaimer","Clinical Disclaimer")}.</span></label>`;
/* Server-side record of acceptance (append-only table); best effort, once per version per device */
async function recordAcceptance(){if(!USER||!legalOk())return;const k="spps_legal_"+USER.id+"_"+LEGAL_VERSION;try{if(localStorage.getItem(k))return}catch(e){}
  try{const {error}=await DATA.legal.record({doc_version:LEGAL_VERSION,accepted_at:USER.meta.legal_accepted_at||null,device:deviceLabel()});if(!error)localStorage.setItem(k,"1")}catch(e){}}
const authShell=inner=>`<div class="auth"><img src="${LOGO}" alt="SPPS – Sport Psychology Practitioner Suite" style="display:block;width:100%;max-width:300px;margin:0 auto 18px"><div class="card">${inner}</div><div class="row" style="justify-content:center;margin-top:14px">${themeBtn()}</div>${legalLinks()}</div>`;
const msgInner=()=>S.authMsg?`<p class="msg ${S.authMsg.err?"err":"ok"}" role="status">${esc(S.authMsg.t)}${S.authMsg.resend?` <a href="#" data-onclick="A.resend();return false">Send the link again</a>`:""}</p>`:"";
const msgHTML=()=>`<div id="authmsg">${msgInner()}</div>`;
/* ================= Human check (Cloudflare Turnstile) =================
   Off until config.js carries a site key, so nothing changes for anyone until the check is switched on at both ends
   (docs/human-check.md). It runs only on the sign-up, sign-in and reset screens, with the Cloudflare box showing
   ("always"), so people can see the check is working and tick it if Cloudflare asks. A token works once, so every
   sign-in call takes a fresh one. Sessions that are already signed in never need it: refreshing a session is exempt. */
const CAP={id:null,tok:"",ready:null,bad:false,wait:[]},CAP_FAIL="The security check did not pass. Please try again.";
const capKey=()=>String((window.SPPS_CONFIG&&SPPS_CONFIG.turnstileSiteKey)||"").trim();
const capOn=()=>!!capKey();
const capBox=()=>capOn()?`<div id="cap" class="cap"></div><p class="small cap-note" id="capnote" role="status" hidden></p>`:"";
function capNote(t){const n=$("capnote");if(!n)return;if(!t){n.hidden=true;n.textContent="";return}n.hidden=false;n.innerHTML=esc(t)+` <a href="#" data-onclick="A.capRetry();return false">Try again</a>`}
/* Cloudflare's own "onload" hook starts the check. turnstile.ready() is not used: it refuses a script added from code
   (async), so the check would never start and nothing would say why. If the hook never fires, say so after 12 seconds. */
function capLoad(){if(window.turnstile&&window.turnstile.render)return Promise.resolve();if(CAP.ready)return CAP.ready;
  CAP.ready=new Promise((ok,no)=>{const t=setTimeout(()=>no(new Error("blocked")),12000);window.spsCapReady=()=>{clearTimeout(t);ok()};
    const s=document.createElement("script");s.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=spsCapReady";
    s.onerror=()=>{clearTimeout(t);s.remove();no(new Error("blocked"))};document.head.appendChild(s)});
  CAP.ready.catch(()=>{CAP.ready=null});return CAP.ready}
function capReset(){if(CAP.id!==null&&window.turnstile)try{window.turnstile.reset(CAP.id)}catch(e){}}
function capDrop(){if(CAP.id!==null&&window.turnstile)try{window.turnstile.remove(CAP.id)}catch(e){}CAP.id=null;CAP.tok="";CAP.bad=false;CAP.wait.splice(0).forEach(w=>{clearTimeout(w.t);w.no(new Error("nobox"))})}
function capMount(){capDrop();const el=$("cap");if(!el||!capOn())return;
  capLoad().then(()=>{if($("cap")!==el)return;
    CAP.id=window.turnstile.render(el,{sitekey:capKey(),appearance:"always",size:"flexible",theme:document.documentElement.dataset.theme==="dark"?"dark":"light",
      callback:t=>{CAP.tok=t;CAP.bad=false;capNote("");capFlush()},
      "error-callback":c=>{CAP.tok="";CAP.bad=true;capNote("The security check hit a problem"+(c?" (code "+String(c).replace(/[^A-Za-z0-9_-]/g,"").slice(0,12)+")":"")+".");capFlush(true);return true},
      "expired-callback":()=>{CAP.tok=""},"timeout-callback":()=>{CAP.tok=""},"refresh-expired":"auto"})
  }).catch(()=>{if($("cap")===el){CAP.bad=true;capNote("The security check could not load.");capFlush(true)}})}
/* hands a waiting sign-in its token (or, when the check is broken, stops it waiting) */
function capFlush(fail){if(fail){CAP.wait.splice(0).forEach(w=>{clearTimeout(w.t);w.no(new Error("blocked"))});return}
  while(CAP.wait.length&&CAP.tok){const w=CAP.wait.shift(),t=CAP.tok;CAP.tok="";clearTimeout(w.t);w.ok(t);capReset()}}
/* a fresh token, "" when the check is off; rejects with a reason capMsg() can word calmly */
function capGet(){if(!capOn())return Promise.resolve("");
  if(CAP.tok){const t=CAP.tok;CAP.tok="";capReset();return Promise.resolve(t)}
  if(!$("cap"))return Promise.reject(new Error("nobox"));if(CAP.bad)return Promise.reject(new Error("blocked"));
  return new Promise((ok,no)=>{const w={ok,no,t:setTimeout(()=>{CAP.wait=CAP.wait.filter(x=>x!==w);no(new Error("slow"))},20000)};CAP.wait.push(w)})}
/* the same, with the button saying so while it waits */
async function capGate(btn){if(!capOn())return "";const old=btn&&btn.textContent;if(btn&&!CAP.tok)btn.textContent="Checking…";
  try{return await capGet()}finally{if(btn&&old!=null)btn.textContent=old}}
const capMsg=x=>x&&x.message==="slow"?"The security check is taking longer than usual. Wait a moment, then try again.":"The security check could not run. Check your connection, or pause any ad blocker for this site, then try again.";
function authMsg(m){S.authMsg=m;const el=$("authmsg");if(el)el.innerHTML=msgInner();else render()}
/* ================= Landing page for signed-out visitors ================= */
const showLanding=()=>{try{return !standalone()&&!/^#(signin|signup)/.test(location.hash)&&!localStorage.getItem("spps_returning")}catch(e){return true}};
const tick='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const lpIcon={lock:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
 send:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h12"/><path d="m12 6 6 6-6 6"/><path d="M20 5v14"/></svg>',
 cloud:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6 9.5 4.25 4.25 0 0 0 7 18Z"/><rect x="10" y="12" width="4" height="3.5" rx=".6"/></svg>'};
function landingHTML(){
  const start=`<button class="btn go1" data-onclick="A.authView('signup')">Start your free trial</button>`;
  const people=[["RS","#1673A3","Riya S. · Archery","No session in 21 days","#D3A32D"],["AK","#177D69","Arjun K. · Boxing","Mood below your threshold","#EB829C"],["MT","#0B2555","Meera T. · Shooting","Nationals in 9 days · plan not started","#EB829C"]];
  const qs=[["How is this athlete doing now, compared with when we started?","Progress charts for every measure you track, from the first session to today."],
    ["What did we do last session, and what's due next?","A timeline of sessions with your notes, what was agreed, and next steps with due dates."],
    ["Who needs me this week?","A dashboard that flags athletes by the rules you set: time since the last session, low mood, sharp changes and upcoming competitions."],
    ["What can I tell the coach without breaking confidentiality?","Coach summaries that contain only what you choose to include, linked to the consent you have recorded."],
    ["Is everything about this athlete safe, and in one place?","One record per athlete for profile, sessions, results, competitions and consent, encrypted before it leaves your device."]];
  const faq=[["Can SPPS read my notes?","No. Your records are encrypted on your device with a records passcode that only you know, before anything is saved or uploaded. We store the encrypted copy and cannot open it."],
    ["What if I forget my records passcode?","Then nobody, including us, can recover your records. Write it down somewhere safe and download a backup from time to time. Your sign-in password, by contrast, can be reset by email."],
    ["Is it free?","Yes, during the trial. There is no card to enter. If we introduce paid plans, we will tell you in advance and you can choose whether to continue."],
    ["Why aren't standardised questionnaires built in?","They are licensed by their publishers. SPPS lets you build your own results sheet for any tool you are licensed to use: name the test and its factors, then record raw, percentile, z, T or sten scores."],
    ["Does it work offline and on Android?","Yes. Once opened, SPPS works without a connection and syncs your changes when you are back online. You can install it on Android, iPhone or a computer from the browser."],
    ["Who can use SPPS?","Sport psychologists, mental performance consultants and trainees under supervision, aged 18 or over. SPPS is a trial version, offered in India for now."]];
  return `<div class="lp">
  <header class="hero"><div class="wrap">
    <nav class="nav" aria-label="SPPS"><img src="${LOGO}" alt="SPPS – Sport Psychology Practitioner Suite"><span style="flex:1"></span><a class="lnk hide-s" href="#how">How it works</a><a class="lnk hide-s" href="#faq">FAQ</a>${themeBtn()}<a class="lnk" href="#signin" data-onclick="A.authView('signin');return false">Sign in</a></nav>
    <div class="hgrid">
      <div>
        <span class="badge"><i></i>Trial version · Free · Offered in India</span>
        <h1>Every athlete.<br><em>One private place.</em></h1>
        <p class="lead">Know how each athlete is doing now compared with when you started, what you agreed last session, and who needs you this week. Sessions, progress charts, competitions and coach updates sit in one record, encrypted so that no one else, not even us, can read your notes.</p>
        <div class="cta">${start}<button class="btn ghost" data-onclick="A.authView('signin')">Sign in</button></div>
        <p class="assure">Free during the trial · No card needed · Delete your account any time</p>
      </div>
      <div class="mock" role="img" aria-label="Example SPPS dashboard with invented athletes">
        <h4>Needs your attention this week <span>3 athletes</span></h4>
        ${people.map(([ini,c,n,t,d])=>`<div class="mrow"><span class="av" style="background:${c}">${ini}</span><div><b>${n}</b><small>${t}</small></div><span class="dot" style="background:${d}"></span></div>`).join("")}
        <div class="mfoot"><svg class="ring" viewBox="0 0 90 90" aria-hidden="true"><circle class="bgc" cx="45" cy="45" r="36"/><circle class="fg" cx="45" cy="45" r="36"/><text x="45" y="51" text-anchor="middle">72%</text></svg>
          <div><b style="font-size:13.5px">Confidence before competition</b><svg class="spark" viewBox="0 0 220 56" preserveAspectRatio="none" aria-hidden="true"><path d="M0 46 L30 40 L60 43 L90 32 L120 34 L150 22 L180 18 L220 10 L220 56 L0 56Z" fill="rgba(41,171,167,.14)"/><path class="l" d="M0 46 L30 40 L60 43 L90 32 L120 34 L150 22 L180 18 L220 10" fill="none" stroke="#29ABA7" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg><small style="color:#4f6382">Week 1 → week 8</small></div></div>
        <div class="chip">${lpIcon.lock} Encrypted on this device</div>
      </div>
    </div>
  </div></header>

  <section class="sec"><div class="wrap">
    <p class="eyebrow">Built around your week</p>
    <h2>Five questions every practitioner asks</h2>
    <p class="sub">SPPS is designed so that each of them takes seconds to answer, not an evening of searching through notebooks, spreadsheets and chats.</p>
    <div class="qgrid">${qs.map(([q,a],i)=>`<div class="q"><div class="n">${i+1}</div><h3>${q}</h3><p>${a}</p></div>`).join("")}</div>
  </div></section>

  <section class="sec alt" id="how"><div class="wrap">
    <p class="eyebrow">Privacy by design</p>
    <h2>Even we can't read your notes</h2>
    <p class="sub">Athletes trust you with things they tell no one else. SPPS is built so that trust never leaves your hands.</p>
    <div class="steps">
      <div class="step">${lpIcon.lock}<h3>1. Locked on your device</h3><p>Everything you write is encrypted in your browser with a records passcode that only you know.</p></div>
      <div class="step">${lpIcon.send}<h3>2. Only scrambled data travels</h3><p>What leaves your device is unreadable. Your passcode is never sent anywhere.</p></div>
      <div class="step">${lpIcon.cloud}<h3>3. Stored safely in India</h3><p>The encrypted copy is kept in Mumbai and syncs to your phone and laptop. Without your passcode it is meaningless, to us and to anyone else.</p></div>
    </div>
    <p class="note"><b>The honest trade-off:</b> because no one else holds your passcode, no one can recover your records if you forget it. Keep it safe, and download a backup now and then.</p>
  </div></section>

  <section class="sec"><div class="wrap">
    <p class="eyebrow">Who it's for</p>
    <h2>Made for the way you practise</h2>
    <p class="sub">Whether you manage a full caseload or are building your first one.</p>
    <div class="who">
      <div><h3>Experienced practitioners</h3><p>See your whole caseload at a glance, spot who needs you first, and keep long-term athletes' histories complete.</p></div>
      <div><h3>Early-career practitioners and trainees</h3><p>Build good record-keeping habits from day one, with structured notes, next steps and consent in one place.</p></div>
      <div><h3>Mental performance consultants</h3><p>Track the measures that matter to each athlete, plan for competitions, and update coaches without oversharing.</p></div>
    </div>
  </div></section>

  <section class="sec alt"><div class="wrap built">
    <div><p class="eyebrow">Shaped by practitioners</p><p class="quote">Designed with input from two rounds of surveys of practising sport psychologists, and <span>built by a practising sport psychologist</span>.</p></div>
    <ul class="ticks">
      <li>${tick}<span>Athlete profiles, session notes and next steps</span></li>
      <li>${tick}<span>Results sheets you design for any tool you're licensed to use</span></li>
      <li>${tick}<span>Competition calendar and pre-competition plans</span></li>
      <li>${tick}<span>Progress charts and "needs attention" flags you control</span></li>
      <li>${tick}<span>Consent-based coach summaries</span></li>
      <li>${tick}<span>Works offline · Installs on phone and computer · Light and dark themes</span></li>
    </ul>
  </div></section>

  <section class="sec" id="faq"><div class="wrap" style="max-width:820px">
    <p class="eyebrow">Questions</p>
    <h2>Before you start</h2>
    <div style="margin-top:24px">${faq.map(([q,a])=>`<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</div>
  </div></section>

  <section class="sec" style="padding-top:0"><div class="wrap"><div class="final">
    <h2>Give every athlete one private place</h2>
    <p class="sub">Set up takes about two minutes: your email, a records passcode, and your first athlete.</p>
    <div class="cta">${start}</div>
    <p class="assure">Free during the trial · No card needed</p>
  </div></div></section>

  <footer><div class="wrap"><span>SPPS by WinMindPerform · Trial version · Offered in India</span>
    <nav aria-label="Legal">${LEGAL_DOCS.map(([k,l])=>legalLink(k,l)).join("")}<a href="#signin" data-onclick="A.authView('signin');return false">Sign in</a></nav></div></footer>
</div>`}
/* ---- small aids used on the sign-in and setup screens */
const pwInput=(id,name,ac,extra,also)=>`<div class="pwbox"><input class="i" id="${id}" ${name?`name="${name}"`:""} type="password" autocomplete="${ac}" ${extra||""}><button type="button" class="rv" data-onclick="A.reveal('${id}',this${also?`,'${also}'`:""})" aria-label="${also?"Show what you typed in both boxes":"Show what you typed"}" aria-pressed="false">Show</button></div>`;
const stepper=n=>`<div class="stepper" aria-label="Step ${n} of 3">${["Account","Confirm email","Records passcode"].map((l,i)=>`<span class="${i+1===n?"on":i+1<n?"dn":""}"><b>${i+1<n?"✓":i+1}</b><span class="lb">${l}</span></span>`).join("<i></i>")}</div>`;
function pwScore(p){if(!p)return 0;let s=p.length>=8?1:0;if(p.length>=12)s++;if(p.length>=16||p.trim().split(/\s+/).length>=3)s++;const v=[/[a-z]/,/[A-Z]/,/[0-9]/,/[^A-Za-z0-9]/].filter(r=>r.test(p)).length;if(s&&v>=3)s++;if(/^(.)\1+$/.test(p)||/^(password|12345678|qwerty)/i.test(p))s=Math.min(s,1);return Math.min(s,4)}
const feedbackBox=id=>`<div class="fbm" aria-hidden="true"><i id="${id}m"></i></div><p class="fb" id="${id}" aria-live="polite"></p>`;
const ago=d=>{const m=Math.round((Date.now()-new Date(d))/60000);return m<1?"just now":m<60?m+" min ago":m<1440?Math.round(m/60)+" h ago":Math.round(m/1440)+" days ago"};
const mailApp=e=>{const d=(e||"").split("@")[1]||"";return /^(gmail|googlemail)\.com$/i.test(d)?["Open Gmail","https://mail.google.com/"]:/^(outlook|hotmail|live|msn)\./i.test(d)?["Open Outlook","https://outlook.live.com/mail/"]:/^yahoo\./i.test(d)?["Open Yahoo Mail","https://mail.yahoo.com/"]:/^(icloud|me|mac)\.com$/i.test(d)?["Open iCloud Mail","https://www.icloud.com/mail"]:/^(rediffmail)\.com$/i.test(d)?["Open Rediffmail","https://mail.rediff.com/"]:null};
const keyIc={acct:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.2-8.2"/><path d="m17 6 2 2"/><path d="m14 9 2 2"/></svg>',
 rec:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>'};
function gateHTML(){
  if(S.auth==="noconfig")return authShell(`<h2>Configuration missing</h2><p class="small mute">config.js or the sign-in library did not load. Reload the page; if it persists, contact the administrator.</p>`);
  if(S.auth==="loading"||S.vaultState==="loading")return authShell(`<h2>Opening SPPS…</h2><div class="meter"><i style="width:40%"></i></div>`);
  if(S.recovery)return authShell(`<h2>Choose a new sign-in password</h2><form data-onsubmit="A.newPassword(event)"><label class="l" for="rp1">New password</label><input class="i" id="rp1" name="password" type="password" autocomplete="new-password" required minlength="8"><label class="l" for="rp2">Type it again</label><input class="i" id="rp2" name="password2" type="password" autocomplete="new-password" required><button class="b" style="width:100%;margin-top:14px">Save new password</button></form><p class="small mute" style="margin:12px 0 0">This changes how you sign in. Your records passcode stays the same.</p>`);
  if(S.auth!=="in"){const v=S.authView;
    if(v==="landing")return landingHTML();
    if(v==="signup")return authShell(`${stepper(1)}<h2>Create your account</h2><p class="small mute" style="margin:-4px 0 6px">About two minutes · Free during the trial · No card needed</p><form data-onsubmit="A.signUp(event)"><label class="l" for="se">Email</label><input class="i" id="se" name="email" type="email" autocomplete="email" required><label class="l" for="sp1">Sign-in password</label>${pwInput("sp1","password","new-password",`required minlength="8" data-oninput="A.pwCheck('sp1','sp2','spfb','Password')"`,"sp2")}<label class="l" for="sp2">Type it again</label><input class="i" id="sp2" name="password2" type="password" autocomplete="new-password" required data-oninput="A.pwCheck('sp1','sp2','spfb','Password')">${feedbackBox("spfb")}${agreeBox()}${capBox()}<button class="b" type="submit" style="width:100%;margin-top:14px">Create account</button></form>${msgHTML()}<p class="small mute" style="margin:12px 0 0">We'll email you a link to confirm your address. No codes.</p><div class="alt"><a href="#" data-onclick="A.authView('signin');return false">I already have an account</a><a href="#" data-onclick="A.authView('landing');return false">What is SPPS?</a></div>`);
    if(v==="forgot")return authShell(`<h2>Reset your sign-in password</h2><form data-onsubmit="A.forgot(event)"><label class="l" for="fe">Email</label><input class="i" id="fe" name="email" type="email" autocomplete="email" required>${capBox()}<button class="b" style="width:100%;margin-top:14px">Email me a reset link</button></form>${msgHTML()}<p class="small mute" style="margin:12px 0 0">This resets how you sign in. A forgotten records passcode cannot be reset by anyone.</p><div class="alt"><a href="#" data-onclick="A.authView('signin');return false">Back to sign in</a></div>`);
    if(v==="sent"){const em=S.authMsg&&S.authMsg.email,app=mailApp(em),su=S.sentKind==="signup";
      return authShell(`${su?stepper(2):""}<h2>Check your email</h2>${msgHTML()}${app&&!(S.authMsg&&S.authMsg.err)?`<a class="b" style="width:100%;margin-top:12px;display:flex" href="${app[1]}" target="_blank" rel="noopener">${app[0]}</a>`:""}<ul class="kp"><li><i>1</i><span>Open the email from SPPS and tap the link${su?" to confirm your address":""}.</span></li><li><i>2</i><span>Not there after a minute? Check your spam or promotions folder.</span></li><li><i>3</i><span>${su?(capOn()?"You can open the link on your phone or this device. Then tap Continue below.":"You can open the link on your phone or this device. This screen carries on by itself afterwards."):"The link works on any device."}</span></li></ul>${su?capBox():""}${su&&PEND_SIGNUP?`<button class="b sec" style="width:100%;margin-top:12px" data-onclick="A.continueSignup(true)">I've confirmed my email. Continue</button>`:""}<div class="alt"><a href="#" data-onclick="A.authView('signin');return false">Back to sign in</a></div>`)}
    return authShell(`<h2>Sign in</h2><form data-onsubmit="A.signIn(event)"><label class="l" for="ie">Email</label><input class="i" id="ie" name="email" type="email" autocomplete="email" required value="${esc(S.authMsg&&S.authMsg.email||"")}"><label class="l" for="ip">Password</label>${pwInput("ip","password","current-password","required")}${capBox()}<button class="b" style="width:100%;margin-top:14px">Sign in</button></form>${msgHTML()}<div class="alt"><a href="#" data-onclick="A.authView('signup');return false">Create an account</a><a href="#" data-onclick="A.authView('forgot');return false">Forgot password?</a></div><p class="small" style="text-align:center;margin:14px 0 0"><a href="#" data-onclick="A.authView('landing');return false">What is SPPS?</a></p>`)}
  if(!legalOk()){const upd=USER.meta&&USER.meta.legal_version;
    return authShell(`<h2>${upd?"We've updated our terms":"Before you continue"}</h2><p class="small mute">${upd?"Please read the updated documents and agree to continue using SPPS.":"Please read and agree to these documents to use SPPS."} The three points that matter most:</p><ul class="kp"><li><i>1</i><span>SPPS is a <b>trial version</b>, offered in India for now.</span></li><li><i>2</i><span>It is a record-keeping tool. It does not diagnose or give clinical advice, and it is <b>not an emergency service</b>.</span></li><li><i>3</i><span><b>Nobody can recover your records passcode</b>, and you remain responsible for athletes' consent.</span></li></ul><p class="small" style="margin:12px 0 0">Read in full: ${LEGAL_DOCS.map(([k,l])=>legalLink(k,l)).join(" · ")}</p><form data-onsubmit="A.acceptLegal(event)">${agreeBox()}<button class="b" style="width:100%;margin-top:14px">Agree and continue</button></form>${msgHTML()}<div class="alt"><span class="small mute">${esc(USER.email)}</span><a href="#" data-onclick="A.signOut();return false">Sign out</a></div>`)}
  if(S.vaultState==="offline-new")return authShell(`<h2>You're offline</h2><p class="small mute">Connect to the internet once so SPPS can fetch your encrypted records for this device.</p><button class="b" data-onclick="A.retryVault()">Try again</button>`);
  if(S.vaultState==="none"){const lg=legacyRaw();
    return authShell(`${stepper(3)}<h2>Set your records passcode</h2><p class="small mute">Last step. SPPS uses two different keys:</p>
    <div class="keys"><div>${keyIc.acct}<span><b>Sign-in password</b>Opens your account. Can be reset by email.</span></div><div>${keyIc.rec}<span><b>Records passcode</b>Opens your notes, on every device. Only you know it, so it can't be reset.</span></div></div>
    <form data-onsubmit="A.createVault(event)"><label class="l" for="np">Records passcode</label>${pwInput("np","np","new-password",`required minlength="8" data-oninput="A.pwCheck('np','np2','npfb','Passcode')"`,"np2")}<label class="l" for="np2">Type it again</label><input class="i" id="np2" name="np2" type="password" autocomplete="new-password" required data-oninput="A.pwCheck('np','np2','npfb','Passcode')">${feedbackBox("npfb")}<p class="small mute" style="margin:8px 0 0">Tip: four unrelated words you can picture together are easy to remember and hard to guess.</p>
    ${lg?`<label class="small" style="display:flex;gap:8px;align-items:flex-start;margin:14px 0 0"><input type="checkbox" name="bring" checked style="margin-top:3px"> Bring in the records already saved in this browser from the earlier device-only version</label>${lg.enc?'<label class="l" for="op">Passcode used for those earlier records (if different)</label><input class="i" id="op" name="op" type="password" autocomplete="off">':""}`:""}
    <label class="small" style="display:flex;gap:8px;align-items:flex-start;margin:14px 0 0"><input type="checkbox" name="ack" style="margin-top:3px"> I have written this passcode down somewhere safe, and I understand that if I forget it, my records cannot be recovered by anyone.</label>
    <button class="b" type="submit" style="width:100%;margin-top:14px">Create my encrypted record</button></form><div class="alt"><span class="small mute">${esc(USER.email)}</span><a href="#" data-onclick="A.signOut();return false">Sign out</a></div>`)}
  if(!VAULT){const rm=PENDING&&PENDING.remote;
    return authShell(`<h2>Unlock your records</h2>${S.lockNote?`<p class="small" style="margin:-2px 0 8px">${esc(S.lockNote)}</p>`:""}${rm&&rm.updated_at?`<p class="ctx">Last saved ${ago(rm.updated_at)}${rm.updated_by_device?" from your "+esc(rm.updated_by_device):""}</p>`:""}<p class="small mute">${PENDING&&PENDING.offline?"You're offline: opening the encrypted copy saved on this device.":"Enter your records passcode."}</p><form data-onsubmit="A.unlock(event)">${pwInput("pw","","current-password",`aria-label="Records passcode" data-onkeyup="A.caps(event)" data-onkeydown="A.caps(event)"`)}<p class="small" id="capsw" style="color:var(--warn);min-height:0;margin:4px 0 0"></p><p id="lockerr" style="color:var(--bad);min-height:20px;margin:6px 0 0"></p><button class="b" id="unb" style="width:100%">Unlock</button></form><div class="alt"><span class="small mute">${esc(USER.email)}</span><a href="#" data-onclick="A.signOut();return false">Sign out</a></div><p class="small mute" style="margin:14px 0 0">Forgotten your records passcode? Nobody can recover it. You can <a href="#" data-onclick="A.resetRecords();return false">start again with an empty record</a>.</p>`)}
  return null}
function historyList(){const h=S.history;if(!h)return"";if(h==="loading")return'<p class="small mute">Loading…</p>';if(h.err)return`<p class="small" style="color:var(--bad)">${esc(h.err)}</p>`;if(!h.length)return'<p class="small mute">No earlier versions yet.</p>';
  return `<div class="tw"><table><tr><th>Saved</th><th>Version</th><th></th></tr>${h.map(x=>`<tr><td>${new Date(x.saved_at).toLocaleString()}</td><td>${x.version}</td><td><button class="b sm sec" data-onclick="A.restoreVersion(${Number(x.id)})">Restore</button></td></tr>`).join("")}</table></div>`}
/* ---- Modal layer. Lives outside the page area, so a re-draw never wipes what is being typed. */
let CLASHP=null,MFOCUS=null;
function ovl(id,h,label){let el=document.getElementById(id);if(!el){el=document.createElement("div");el.id=id;document.body.appendChild(el)}
  if(!MFOCUS)MFOCUS=document.activeElement;
  el.innerHTML=`<div class="ovl" data-onclick="A.ovlBack(event)"><div class="mdl" role="dialog" aria-modal="true" aria-label="${esc(label)}" tabindex="-1">${h}</div></div>`;
  const f=el.querySelector("input:not([type=hidden]):not([type=radio]),select,textarea");setTimeout(()=>{const t=f||el.querySelector(".mdl");if(t)t.focus()},0)}
const ovlOpen=id=>{const el=document.getElementById(id);return !!(el&&el.innerHTML)};
function closeModal(){const el=document.getElementById("mroot");if(el)el.innerHTML="";if(!ovlOpen("clashroot")&&MFOCUS){try{MFOCUS.focus()}catch(e){}MFOCUS=null}}
function closeClash(){const el=document.getElementById("clashroot");if(el)el.innerHTML="";CLASHP=null}
document.addEventListener("keydown",e=>{if(e.key==="Escape"){if(ovlOpen("clashroot"))closeClash();else if(ovlOpen("mroot"))closeModal()}});
function apSetField(form,name,v){const i=form&&form.querySelector("[name="+name+"]");if(i){i.value=v;if(i.focus)i.focus()}}
function apWhenOk(date,tm,form){if(!date){toast("Pick a date.");return false}
  if(date<today()||(date===today()&&tm&&hmin(tm)<=apNow())){toast("That date or time has already passed.");return false}return true}
const lenOpts=sel=>[["",apLenDef()+" min (default)"],[30,"30 min"],[45,"45 min"],[60,"60 min"],[90,"90 min"]].filter(x=>x[0]===""||+x[0]!==apLenDef()).map(([v,l])=>`<option value="${v}" ${(+sel||"")===(+v||"")?"selected":""}>${l}</option>`).join("");
const whenFields=(date,tm,len,pre)=>`<div class="f2"><div><label class="l" for="${pre}d">Date</label><input class="i" id="${pre}d" type="date" name="date" value="${esc(date||"")}" min="${today()}" required></div><div><label class="l" for="${pre}t">Time <span class="mute small">(optional)</span></label><input class="i" id="${pre}t" type="time" name="apTime" value="${esc(tm||"")}"></div></div>
  <p class="fhint">Leave the time empty if only the day is decided. It books straight away and shows as "time to be fixed".</p>
  <label class="l" for="${pre}l">Length</label><select class="i" id="${pre}l" name="len" style="max-width:220px">${lenOpts(len)}</select>`;
const mBtns=(ok,label)=>`<div class="row" style="margin-top:14px;justify-content:flex-end"><button type="button" class="b sec" data-onclick="A.closeModal()">Cancel</button><button class="b">${label||"Save"}</button></div>`;
function apBookForm(aid,date){const pick=aid?`<input type="hidden" name="athleteId" value="${esc(aid)}"><p class="small mute" style="margin:0 0 6px">For <b>${esc((ath(aid)||{}).name||"")}</b></p>`:`<label class="l" for="bkA">Athlete</label><select class="i" id="bkA" name="athleteId">${db.athletes.map(a=>`<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select>`;
  ovl("mroot",`<form data-onsubmit="A.apSaveBook(event)"><h2 style="margin:0 0 8px">Book an appointment</h2>${pick}
   <label class="l">Type</label><div class="chips" role="radiogroup" aria-label="Type"><label><input type="radio" name="what" value="followup" checked><span>Follow-up</span></label><label><input type="radio" name="what" value="session"><span>Session</span></label></div>
   ${whenFields(date||"","",0,"bk")}<label class="l" for="bkN">Private note <span class="mute small">(optional; never in athlete or coach summaries)</span></label><textarea class="i" id="bkN" name="note" rows="2" maxlength="500"></textarea>${mBtns(1,"Book")}</form>`,"Book an appointment")}
function ivForm(s){ovl("mroot",`<form data-onsubmit="A.ivSaveSession(event,'${s.id}')"><h2 style="margin:0 0 8px">Interventions used</h2><p class="small mute" style="margin:0">${esc((ath(s.athleteId)||{}).name||"")} · ${esc(fmtS(s.date))}. Only you see this. It works on locked sessions too.</p><div style="margin-top:8px">${ivPicker(s.ivIds,"ivm",s.athleteId)}</div>${mBtns(1,"Save")}</form>`,"Interventions used")}
function ivManage(){const l=db.ivs.slice().sort((a,b)=>a.name.localeCompare(b.name));
  return `<div class="card" style="margin-top:16px"><h2>Interventions you use</h2><p class="small mute">These are the tags you pick on each session, so you can later see what was used with whom and how scores moved. Only you see them. Rename freely: past sessions keep their tag. Archive one to hide it from the picker. Delete is only for ones no session uses.</p>
   <div>${l.map(x=>{const n=ivUsed(x.id);return `<div class="row" style="gap:8px;margin:6px 0;flex-wrap:wrap"><input class="i" style="flex:1;min-width:180px${x.on?"":";opacity:.6"}" value="${esc(x.name)}" maxlength="60" aria-label="Intervention name" data-onchange="A.ivRename('${x.id}',this)"><span class="small mute">${n} session${n===1?"":"s"}</span><button class="b sm sec" data-onclick="A.ivToggle('${x.id}')">${x.on?"Archive":"Restore"}</button>${n?"":`<button class="b sm sec" data-onclick="A.ivDel('${x.id}')">Delete</button>`}</div>`}).join("")}</div>
   <form data-onsubmit="A.ivAdd(event)" class="row" style="margin-top:10px;gap:8px"><input class="i" name="name" maxlength="60" placeholder="Add an intervention" aria-label="New intervention" style="flex:1;min-width:180px" required><button class="b sm">Add</button></form></div>`}
function apTimeForm(q){ovl("mroot",`<form data-onsubmit="A.apSaveTime(event,'${q.id}')"><h2 style="margin:0 0 8px">Set the time</h2><p class="small mute" style="margin:0">${esc(ath(q.athleteId).name)} · ${esc(fmtS(q.date))}</p>
  <label class="l" for="stT">Time</label><input class="i" id="stT" type="time" name="apTime" required style="max-width:160px"><label class="l" for="stL">Length</label><select class="i" id="stL" name="len" style="max-width:220px">${lenOpts(q.len)}</select>${mBtns(1,"Save time")}</form>`,"Set the time")}
function apMoveForm(q){ovl("mroot",`<form data-onsubmit="A.apSaveMove(event,'${q.id}')"><h2 style="margin:0 0 8px">Move this appointment</h2><p class="small mute" style="margin:0">${esc(ath(q.athleteId).name)} · now ${esc(fmtT(q.date,q.apTime))}</p>
  ${whenFields(q.date,q.apTime,q.len,"mv")}<label class="l">Who asked?</label><div class="chips" role="radiogroup" aria-label="Who asked"><label><input type="radio" name="by" value="athlete" checked><span>The athlete</span></label><label><input type="radio" name="by" value="me"><span>I did</span></label></div>
  <label class="l" for="mvN">Private note <span class="mute small">(optional)</span></label><textarea class="i" id="mvN" name="note" rows="2" maxlength="500"></textarea>${mBtns(1,"Move")}</form>`,"Move this appointment")}
function apOutForm(q){const nm=esc(ath(q.athleteId).name);ovl("mroot",`<form data-onsubmit="A.apSaveOut(event,'${q.id}')"><h2 style="margin:0 0 8px">What happened?</h2><p class="small mute" style="margin:0">${nm} · ${esc(fmtT(q.date,q.apTime))}</p>
  <div class="chips" role="radiogroup" aria-label="What happened" style="margin-top:8px"><label><input type="radio" name="res" value="noshow"><span>Did not attend</span></label><label><input type="radio" name="res" value="cancelled"><span>Cancelled</span></label></div>
  <p class="fhint">To change the date instead, use Move.</p>
  <label class="l">Who cancelled? <span class="mute small">(for Cancelled)</span></label><div class="chips" role="radiogroup" aria-label="Who cancelled"><label><input type="radio" name="by" value="athlete" checked><span>The athlete</span></label><label><input type="radio" name="by" value="me"><span>I did</span></label></div>
  <label class="l" style="margin-top:12px">Rebook now? <span class="mute small">(optional)</span></label>${whenFields("","",0,"ou").replace(' required','')}
  <p class="fhint"><b>Leave the date empty</b> if nothing is booked yet. ${nm} then appears under Needs rebooking until you book the next appointment.</p>
  <label class="l" for="ouN">Private note <span class="mute small">(optional)</span></label><textarea class="i" id="ouN" name="note" rows="2" maxlength="500"></textarea>${mBtns(1,"Save")}</form>`,"What happened to this appointment")}
function apGuard(q,go,setTime){const c=apClash(q);if(!c.hard.length&&!c.same.length&&!c.comp.length){go();return}
  CLASHP={go,setTime};const nm=ath(q.athleteId).name,l=q.len||apLenDef(),st=hmin(q.apTime);let h="";
  if(c.hard.length){h+=`<h2 style="margin:0 0 6px;color:var(--bad)">Time slot already booked</h2>`+c.hard.map(x=>`<div class="alert bad"><b>${esc((ath(x.athleteId)||{}).name)}</b>${x.athleteId===q.athleteId?" (same athlete)":""} is booked ${esc(fmtS(x.date))}, ${esc(tmS(x.apTime))} to ${esc(tmS(mhm(apEnd(x))))}.<br>You are trying ${esc(tmS(q.apTime))} to ${esc(tmS(mhm(st+l)))}.</div>`).join("");
    const fr=apFree(q,3);if(fr.length)h+=`<p class="small mute" style="margin:8px 0 4px">Free at this length on ${esc(fmtS(q.date))}:</p><div class="chips">${fr.map(t=>`<button type="button" class="b sm sec" data-onclick="A.clashPick('${mhm(t)}')">${esc(tmS(mhm(t)))}</button>`).join("")}</div>`}
  else h+=`<h2 style="margin:0 0 6px">Heads-up</h2>`;
  c.same.forEach(x=>h+=`<div class="alert warn">${esc(nm)} already has an appointment that day${x.apTime?" at "+esc(tmS(x.apTime)):" (time to be fixed)"}.</div>`);
  c.comp.forEach(x=>h+=`<div class="alert warn">${esc(nm)} has a competition that day: ${esc(x.name)}.</div>`);
  h+=`<div class="row" style="margin-top:14px;justify-content:flex-end"><button type="button" class="b sec" data-onclick="A.clashChange()">${c.hard.length?"Pick another time":"Change"}</button><button type="button" class="b ${c.hard.length?"bad":""}" data-onclick="A.clashGo()">Book anyway</button></div>`;
  ovl("clashroot",h,"Appointment clash")}
function render(){
  const r=$("root");
  const gate=gateHTML();if(gate!==null){closeModal();closeClash();r.innerHTML=gate;capMount();const i=r.querySelector("input:not([type=checkbox])");if(i&&!r.querySelector(".auth [data-nofocus]"))setTimeout(()=>i.focus(),0);return}
  let v="";try{v=S.view==="home"?vHome():S.view==="athletes"?vAthletes():S.view==="athlete"?vAthlete():S.view==="privacy"?vPrivacy():S.view==="notifs"?vNotifs():vSettings()}catch(e){console.error(e);v=`<div class="card">Something went wrong: ${esc(e.message)}</div>`}
  r.innerHTML=shell(v);capMount();
  const on=r.querySelector(".ptabs button.on");if(on&&on.parentElement.scrollWidth>on.parentElement.clientWidth){const p=on.parentElement;p.scrollLeft=Math.max(0,on.offsetLeft-(p.clientWidth-on.offsetWidth)/2)}
}
/* Auto-lock after inactivity */
["click","keydown","pointermove","touchstart"].forEach(ev=>document.addEventListener(ev,()=>{lastAct=Date.now()},{passive:true}));
setInterval(()=>{idleLock()},30000);
window.addEventListener("online",()=>{SYNC={state:"saving"};syncUI();schedulePush(0);pull(true)});
window.addEventListener("offline",()=>{SYNC={state:"offline"};syncUI()});
const idleLock=()=>{const m=db.settings.autoLock;if(VAULT&&m>0&&Date.now()-lastAct>m*60000){A.lock("Auto-locked after inactivity");return true}return false};
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"){if(PEND_SIGNUP&&S.authView==="sent")A.continueSignup(false);if(!idleLock())pull(true);alTick()}else{schedulePush(0);try{wpSync()}catch(e){}}});
window.addEventListener("pageshow",()=>{idleLock()});
setInterval(()=>pull(true),120000);setInterval(()=>{try{alTick()}catch(e){}},30000);
document.addEventListener("click",e=>{if(!e.target.closest(".search")){const o=$("sr");if(o)o.innerHTML=""}});
/* ---- Keep records from being cleared, installation, offline and updates */
let installEvt=null;
const standalone=()=>(window.matchMedia&&matchMedia("(display-mode: standalone)").matches)||navigator.standalone===true;
async function persistStorage(){try{if(navigator.storage&&navigator.storage.persist){S.persisted=(await navigator.storage.persisted())||(await navigator.storage.persist())}}catch(e){}}
(async()=>{try{if(navigator.storage&&navigator.storage.persisted)S.persisted=await navigator.storage.persisted()}catch(e){}})();
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();installEvt=e;if(S.view==="settings"&&!locked())render()});
window.addEventListener("appinstalled",()=>{installEvt=null;persistStorage();toast("SPPS installed on this device.")});
if("serviceWorker" in navigator&&(location.protocol==="https:"||["localhost","127.0.0.1"].includes(location.hostname))){
  let wantReload=false;
  navigator.serviceWorker.addEventListener("controllerchange",()=>{if(wantReload)location.reload()});
  navigator.serviceWorker.addEventListener("message",e=>{if(e.data&&e.data.type==="alert-open")alOpen(e.data.go)});
  navigator.serviceWorker.register("sw.js").then(reg=>{
    const ask=w=>toast("A new version of SPPS is ready.",()=>{wantReload=true;w.postMessage("skipWaiting")},"Reload");
    if(reg.waiting&&navigator.serviceWorker.controller)ask(reg.waiting);
    reg.addEventListener("updatefound",()=>{const w=reg.installing;if(w)w.addEventListener("statechange",()=>{if(w.state==="installed"&&navigator.serviceWorker.controller)ask(w)})});
    setInterval(()=>reg.update().catch(()=>{}),3600000)}).catch(()=>{})}
{const g=new URLSearchParams(location.search).get("go");if(g){alOpen(g);try{history.replaceState(null,"",location.pathname+location.hash)}catch(e){}}}
/* ================= Event wiring (no inline handlers) =================
   Templates mark an element with data-onclick, data-onsubmit, data-oninput, data-onchange, data-onkeyup or data-onkeydown.
   The value is a short list of calls such as "A.go('athletes');return false". It is read as data and never evaluated,
   so the page can run under a Content-Security-Policy that forbids inline scripts and inline handlers. Only functions
   that exist on A can be called, and arguments are limited to literals, event, this and this.<property path>. */
function splitTop(str,sep){const out=[];let cur="",q="";for(let i=0;i<str.length;i++){const c=str[i];
  if(q){cur+=c;if(c==="\\"&&i+1<str.length)cur+=str[++i];else if(c===q)q="";continue}
  if(c==="'"||c==='"'){q=c;cur+=c;continue}if(c===sep){out.push(cur);cur="";continue}cur+=c}out.push(cur);return out}
const BAD_PATH=new Set(["__proto__","constructor","prototype"]);
function callArg(t,el,ev){t=t.trim();
  if(/^'(?:[^'\\]|\\.)*'$/.test(t)||/^"(?:[^"\\]|\\.)*"$/.test(t))return t.slice(1,-1).replace(/\\(['"\\])/g,"$1");
  if(/^-?\d+(?:\.\d+)?$/.test(t))return Number(t);
  if(t==="true")return true;if(t==="false")return false;if(t==="null")return null;
  if(t==="event")return ev;if(t==="this")return el;
  if(/^this(?:\.[A-Za-z_$][\w$]*)+$/.test(t)){let o=el;for(const k of t.split(".").slice(1)){if(BAD_PATH.has(k)||o==null)throw new Error("bad handler argument: "+t);o=o[k]}return o}
  throw new Error("bad handler argument: "+t)}
const ARG_OK=[/^'(?:[^'\\]|\\.)*'$/,/^"(?:[^"\\]|\\.)*"$/,/^-?\d+(?:\.\d+)?$/,/^(?:true|false|null|event|this)$/,/^this(?:\.[A-Za-z_$][\w$]*)+$/];
/* checks the whole list first, so a bad handler runs nothing */
function parseCalls(code){const steps=[];
  for(const raw of splitTop(code,";")){const st=raw.trim();if(!st)continue;
    if(st==="return false"){steps.push({ret:true});break}
    const m=/^A\.([A-Za-z_]\w*)\(([\s\S]*)\)$/.exec(st);
    if(!m||!Object.prototype.hasOwnProperty.call(A,m[1])||typeof A[m[1]]!=="function")throw new Error("bad handler: "+st);
    const body=m[2].trim(),args=body===""?[]:splitTop(body,",").map(a=>a.trim());
    args.forEach(a=>{if(!ARG_OK.some(r=>r.test(a))||/\.(?:__proto__|constructor|prototype)(?:\.|$)/.test(a))throw new Error("bad handler argument: "+a)});
    steps.push({name:m[1],args})}
  return steps}
function runCall(code,el,ev){for(const st of parseCalls(code)){if(st.ret){ev.preventDefault();return}A[st.name](...st.args.map(a=>callArg(a,el,ev)))}}
function onDispatch(ev){const attr="data-on"+ev.type;
  for(const n of ev.composedPath()){if(n.nodeType===1&&n.hasAttribute(attr)){runCall(n.getAttribute(attr),n,ev);if(ev.cancelBubble)break}}}
["click","submit","input","change","keyup","keydown"].forEach(t=>document.addEventListener(t,onDispatch));
applyTheme();boot();
