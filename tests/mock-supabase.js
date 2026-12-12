/* Test-only stand-in for supabase-js. Implements just the calls SPPS makes, against tests/mock_server.py. */
(function(){
  const call=async(op,body,uid)=>{const r=await fetch("/__mock/"+op,{method:"POST",headers:{"Content-Type":"application/json","X-User":uid||""},body:JSON.stringify(body||{})});return r.json()};
  function createClient(url,key,opts){
    const SK=(opts&&opts.auth&&opts.auth.storageKey)||"sb-auth";
    let session=null;try{session=JSON.parse(localStorage.getItem(SK))}catch(e){}
    const subs=[];const emit=(ev)=>subs.forEach(cb=>{try{cb(ev,session)}catch(e){console.error(e)}});
    const uid=()=>session&&session.user.id;
    const err=m=>({message:m});
    const auth={
      onAuthStateChange(cb){subs.push(cb);setTimeout(()=>cb("INITIAL_SESSION",session),0);return {data:{subscription:{unsubscribe(){}}}}},
      async getSession(){return {data:{session}}},
      async signInWithPassword({email,password,options}){const r=await call("signin",{email,password,captchaToken:options&&options.captchaToken});if(r.error)return {error:err(r.error)};session={user:r.user,access_token:"t"};localStorage.setItem(SK,JSON.stringify(session));emit("SIGNED_IN");return {data:{session},error:null}},
      async signUp({email,password,options}){const r=await call("signup",{email,password,data:options&&options.data,captchaToken:options&&options.captchaToken});return r.error?{error:err(r.error)}:{data:{},error:null}},
      async resend({options}){const r=await call("resend",{captchaToken:options&&options.captchaToken});return r.error?{error:err(r.error)}:{error:null}},
      async resetPasswordForEmail(email,o){const r=await call("reset",{email,captchaToken:o&&o.captchaToken});return r.error?{error:err(r.error)}:{error:null}},
      async updateUser({password,data}){const r=await call("setpw",{password,data},uid());if(r.error)return {data:null,error:err(r.error)};session={...session,user:r.user};localStorage.setItem(SK,JSON.stringify(session));emit("USER_UPDATED");return {data:{user:r.user},error:null}},
      async signOut(){session=null;localStorage.removeItem(SK);emit("SIGNED_OUT");return {error:null}}
    };
    const wrap=p=>p.then(r=>r.error?{data:null,error:err(r.error)}:{data:r.data===undefined?null:r.data,error:null}).catch(e=>({data:null,error:err("Failed to fetch")}));
    function from(table){
      const q={table,filters:{},mode:"select"};
      const b={
        select(){return b},order(){return b},limit(){return b},
        eq(k,v){q.filters[k]=v;return b},
        delete(){q.mode="delete";return b},
        insert(row){q.mode="insert";q.row=row;return b},
        maybeSingle(){if(table==="vaults")return wrap(call("get_vault",{},uid()));return wrap(call("history_one",{id:q.filters.id},uid()))},
        then(res,rej){let p;
          if(q.mode==="insert"&&table==="legal_acceptances")p=wrap(call("legal_insert",q.row,uid()));
          else if(q.mode==="delete")p=wrap(call("delete_vault",{},uid()));
          else if(table==="vault_history")p=wrap(call("history",{},uid()));
          else p=wrap(call("get_vault",{},uid()));
          return p.then(res,rej)}
      };return b}
    async function rpc(name,params){if(name==="save_vault")return wrap(call("save_vault",params,uid()));if(name==="delete_my_account")return wrap(call("delete_account",{},uid()));if(name==="get_push_public_key")return wrap(call("push_key",{},uid()));if(name==="register_push_subscription")return wrap(call("push_register",params,uid()));if(name==="unregister_push_subscription")return wrap(call("push_unregister",params,uid()));if(name==="sync_push_schedule")return wrap(call("push_sync",params,uid()));return {error:err("unknown rpc")}}
    return {auth,from,rpc}
  }
  window.supabase={createClient};
})();
