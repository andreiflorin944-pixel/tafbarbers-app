// Codul QR de pe voucherul „Cadou sub brad” (/surpriza/COD): necumpărat → cumpărare cu reducerea; cumpărat → prezentare + programare.
const B='http://127.0.0.1:8787';
const req=async(m,p,b,t)=>{const r=await fetch(B+(p.startsWith('/v1')||p.startsWith('/surpriza')?p:'/v1'+p),{method:m,redirect:'manual',headers:{'Content-Type':'application/json',...(t&&{Authorization:'Bearer '+t})},body:b?JSON.stringify(b):undefined});let body=null;try{body=await r.clone().json()}catch{};return{status:r.status,body,r}};
const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)process.exitCode=1};
const day=(k)=>new Date(Date.now()+k*864e5).toISOString().slice(0,10);
let r=await req('POST','/admin/login',{email:'owner@taf.ro',password:'parola-lunga-1'});const at=r.body.token;
r=await req('GET','/admin/automations',null,at);await req('PUT','/admin/automations',{...r.body,giftCard:{...r.body.giftCard,enabled:true}},at);
await req('PUT','/admin/season-campaign',{enabled:true,theme:'christmas',target:'gift_card',amount:180,packageName:'Experiența TAF',packageItems:'Tuns, Aranjarea bărbii',packagePrice:149.99,startsAt:day(-1),endsAt:day(30),voucherFrom:day(2),voucherDays:60,bookFrom:day(3)},at);
r=await req('POST','/admin/gift-promos',{batch:'sub brad',kind:'fixed',value:20,maxUses:1,prefix:'CRACIUN',count:2},at);
r=await req('GET','/admin/gift-promos',null,at);const codes=r.body.filter(p=>p.batch==='sub brad').map(p=>p.code);
let x=await fetch(B+'/surpriza/'+codes[0],{redirect:'manual'});ok(x.status===302&&x.headers.get('location')==='/cadou?cod='+codes[0],'not bought: goes to purchase with code '+x.headers.get('location'));
x=await fetch(B+'/surpriza/NUEXISTA',{redirect:'manual'});ok(x.status===302,'unknown code: purchase page');
r=await req('POST','/admin/gift-cards',{amount:180,recipientName:'Mihai',recipientPhone:'0744123456',message:'Te iubesc!',payMethod:'cash',promoCode:codes[1]},at);ok(r.status===201,'bought at salon with code');
x=await fetch(B+'/surpriza/'+codes[1].toLowerCase(),{redirect:'manual'});const h=await x.text();
ok(x.status===200&&h.includes('Experiența TAF')&&h.includes('Un răsfăț doar pentru tine')&&h.includes('Te iubesc')&&h.includes('Te găsim după numărul')&&!h.includes(r.body.code),'bought: presentation page with booking steps');

