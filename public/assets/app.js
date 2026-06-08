const $ = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => [...r.querySelectorAll(s)];
async function api(path, options={}){
  const res = await fetch(path,{credentials:'include',headers:{'Content-Type':'application/json',...(options.headers||{})},...options});
  const data = await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error||'Request failed');
  return data;
}
function toast(el,msg,type='ok'){ if(!el) return; el.textContent=msg; el.className=`status-message ${type}`; }
function money(v){ return `KSh ${Number(v||0).toLocaleString()}`; }
function dateFmt(v){ try{return new Date(v).toLocaleString()}catch{return v||''} }

const menuButton = $('.menu-toggle'); const nav = $('.site-nav');
if(menuButton&&nav){menuButton.addEventListener('click',()=>{const open=nav.classList.toggle('open');menuButton.setAttribute('aria-expanded',open?'true':'false')})}
$$('.amount-grid button').forEach(btn=>btn.addEventListener('click',()=>{ $$('.amount-grid button').forEach(b=>b.classList.remove('active')); btn.classList.add('active'); const input=$('#supportAmount'); if(!input)return; if(btn.dataset.amount==='other'){input.value='';input.readOnly=false;input.focus()}else{input.value=btn.dataset.amount;input.readOnly=true}}));

const registerForm = $('#registerForm');
if(registerForm){registerForm.addEventListener('submit',async e=>{e.preventDefault(); const fd=new FormData(registerForm); const note=$('#registerNote'); const payload=Object.fromEntries(fd.entries()); payload.consent=$('#regConsent')?.checked; try{const r=await api('/api/auth/register',{method:'POST',body:JSON.stringify(payload)}); toast(note,r.message); registerForm.reset(); setTimeout(()=>location.href='/login',900)}catch(err){toast(note,err.message,'error')}})}
const loginForm = $('#loginForm');
if(loginForm){loginForm.addEventListener('submit',async e=>{e.preventDefault(); const fd=new FormData(loginForm); const note=$('#loginNote'); try{const r=await api('/api/auth/login',{method:'POST',body:JSON.stringify(Object.fromEntries(fd.entries()))}); toast(note,'Login successful. Opening your workspace.'); setTimeout(()=>location.href=r.dashboard,450)}catch(err){toast(note,err.message,'error')}})}
const logoutBtn = $('#logoutBtn'); if(logoutBtn){logoutBtn.addEventListener('click',async()=>{await api('/api/auth/logout',{method:'POST'}).catch(()=>{}); location.href='/';})}

const supportForm = $('#supportForm');
if(supportForm){supportForm.addEventListener('submit',async e=>{e.preventDefault(); const fd=new FormData(supportForm); const note=$('#supportNote'); try{const r=await api('/api/support',{method:'POST',body:JSON.stringify(Object.fromEntries(fd.entries()))}); toast(note,r.message); supportForm.reset(); $$('.amount-grid button').forEach(b=>b.classList.remove('active'))}catch(err){toast(note,err.message,'error')}})}
const messageForm = $('#messageForm');
if(messageForm){messageForm.addEventListener('submit',async e=>{e.preventDefault(); const fd=new FormData(messageForm); const note=$('#messageNote'); try{const r=await api('/api/messages',{method:'POST',body:JSON.stringify(Object.fromEntries(fd.entries()))}); toast(note,r.message); messageForm.reset()}catch(err){toast(note,err.message,'error')}})}

async function loadAccount(){
 if(!$('#accountApp'))return;
 try{const data=await api('/api/account'); $('#accountName').textContent=data.user.fullName; $('#accountRole').textContent=data.user.role.replace('_',' '); $('#profileBox').innerHTML=`<p><strong>Phone:</strong> ${data.user.phone}</p><p><strong>Email:</strong> ${data.user.email||'Not added'}</p><p><strong>Constituency:</strong> ${data.user.constituency||'Not added'}</p><p><strong>Ward:</strong> ${data.user.ward||'Not added'}</p><p><strong>Location:</strong> ${data.user.location||'Not added'}</p>`;
 $('#accountContributions').innerHTML=data.contributions.length?data.contributions.map(c=>`<tr><td>${money(c.amount)}</td><td><span class="pill ${c.status}">${c.status}</span></td><td>${c.mpesa_code||'-'}</td><td>${dateFmt(c.created_at)}</td></tr>`).join(''):'<tr><td colspan="4">No support records yet.</td></tr>';
 $('#accountMessages').innerHTML=data.messages.length?data.messages.map(m=>`<tr><td>${m.category||'General'}</td><td>${m.message}</td><td>${dateFmt(m.created_at)}</td></tr>`).join(''):'<tr><td colspan="3">No messages yet.</td></tr>';
 }catch(e){location.href='/login'}
}
loadAccount();

let adminCache=null;
const roleLabels={supporter:'Supporter',volunteer:'Volunteer',mobilizer:'Mobilizer',community_contact:'Community Contact',digital_supporter:'Digital Supporter',manager:'Campaign Manager',finance:'Finance',jane:'Jane',developer:'Developer',admin:'Admin'};
const allRoles=['supporter','volunteer','mobilizer','community_contact','digital_supporter','manager','finance','jane','developer','admin'];
async function loadAdmin(){
 if(!$('#adminApp'))return;
 try{
  adminCache=await api('/api/admin/summary');
  const audits=await api('/api/admin/audits').catch(()=>({audits:[]}));
  const s=adminCache.stats;
  $('#statSupporters').textContent=s.totalSupporters;
  $('#statRaised').textContent=money(s.totalRaised);
  $('#statContrib').textContent=s.totalContributions;
  $('#statMessages').textContent=s.totalMessages;
  $('#contributorsTable').innerHTML=adminCache.contributions.map(c=>`<tr><td>${c.full_name||'-'}</td><td>${c.phone}</td><td>${money(c.amount)}</td><td>${c.mpesa_code||'-'}</td><td><span class="pill ${c.status}">${c.status}</span></td><td>${dateFmt(c.created_at)}</td><td><select class="select-small contribution-status" data-id="${c.id}"><option value="">Update</option><option value="confirmed">Confirm</option><option value="rejected">Reject</option><option value="pending">Pending</option><option value="submitted">Submitted</option></select></td></tr>`).join('')||'<tr><td colspan="7">No contribution records.</td></tr>';
  $('#usersTable').innerHTML=adminCache.users.map(u=>`<tr><td>${u.full_name}</td><td>${u.phone}</td><td>${u.email||'-'}</td><td><select class="select-small user-role" data-id="${u.id}">${allRoles.map(r=>`<option value="${r}" ${u.role===r?'selected':''}>${roleLabels[r]||r}</option>`).join('')}</select></td><td><select class="select-small user-status" data-id="${u.id}"><option value="active" ${u.status==='active'?'selected':''}>Active</option><option value="inactive" ${u.status==='inactive'?'selected':''}>Inactive</option><option value="suspended" ${u.status==='suspended'?'selected':''}>Suspended</option></select></td><td>${u.constituency||'-'}</td><td>${u.ward||'-'}</td><td><button class="mini-btn save-user" data-id="${u.id}">Save</button></td></tr>`).join('')||'<tr><td colspan="8">No user records.</td></tr>';
  $('#messagesTable').innerHTML=adminCache.messages.map(m=>`<tr><td>${m.full_name||'-'}</td><td>${m.phone||'-'}</td><td>${m.category||'General'}</td><td>${m.message}</td><td>${m.constituency||'-'}</td><td>${m.ward||'-'}</td><td>${dateFmt(m.created_at)}</td></tr>`).join('')||'<tr><td colspan="7">No messages.</td></tr>';
  $('#themesBox').innerHTML=adminCache.themes.length?adminCache.themes.map(t=>`<span class="pill">${t.theme}: ${t.count}</span>`).join(' '):'<span class="pill">No themes yet</span>';
  const auditTable=$('#auditTable');
  if(auditTable){auditTable.innerHTML=(audits.audits||[]).map(a=>`<tr><td>${a.action}</td><td>${a.user_id||'-'}</td><td>${a.ip||'-'}</td><td>${dateFmt(a.created_at)}</td></tr>`).join('')||'<tr><td colspan="4">No activity yet.</td></tr>'}
  $$('.contribution-status').forEach(sel=>sel.addEventListener('change',async()=>{ if(!sel.value)return; await api(`/api/admin/contributions/${sel.dataset.id}`,{method:'PATCH',body:JSON.stringify({status:sel.value})}); loadAdmin(); }));
  $$('.save-user').forEach(btn=>btn.addEventListener('click',async()=>{ const id=btn.dataset.id; const role=$(`.user-role[data-id="${id}"]`)?.value; const status=$(`.user-status[data-id="${id}"]`)?.value; try{ await api(`/api/admin/users/${id}`,{method:'PATCH',body:JSON.stringify({role,status})}); btn.textContent='Saved'; setTimeout(()=>loadAdmin(),450)}catch(e){btn.textContent='Denied'; setTimeout(()=>{btn.textContent='Save'},1200)} }));
 }catch(e){location.href='/login'}
}
loadAdmin();
const exportBtn=$('#exportCsv'); if(exportBtn){exportBtn.addEventListener('click',()=>{ if(!adminCache)return; const rows=[['Name','Phone','Amount','M-Pesa Code','Status','Date'],...adminCache.contributions.map(c=>[c.full_name||'',c.phone,c.amount,c.mpesa_code||'',c.status,c.created_at])]; const csv=rows.map(r=>r.map(x=>`"${String(x).replaceAll('"','""')}"`).join(',')).join('\n'); const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'})); a.download='jane-support-contributions.csv'; a.click(); })}
