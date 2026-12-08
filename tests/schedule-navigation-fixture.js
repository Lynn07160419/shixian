const nativeFetch=window.fetch;
const stamp='2026-12-08T00:00:00.000Z';
const snapshot={app:'shixian',version:2,threads:[],entries:[],links:[],todos:[],attachments:[],schedules:[{id:1,date:'2026-12-10',title:'12月10日安排',items:[{time:'08:00–09:00',text:'样例任务',done:false,thread_id:null,todo_id:null}],created_at:stamp,updated_at:stamp}],sequences:{schedules:1}};
const params=new URLSearchParams(location.search),delay=Number(params.get('delay')||0),fail=params.has('fail');
let calendarCalls=0,revision=0,courseTitle='样例课程';
window.addEventListener('fixture:course-title',event=>{courseTitle=event.detail;});
window.fetch=async(resource,options={})=>{
 const url=new URL(resource,location.href),method=options.method||'GET';
 if(!url.pathname.startsWith('/api/shixian/'))return nativeFetch(resource,options);
 if(url.pathname.endsWith('/snapshot')){
  if(method==='GET')return Response.json({snapshot,revision});
  if(method!=='PATCH')throw Error('Unexpected fixture write');
  const body=JSON.parse(options.body);if(Object.keys(body.changes).some(name=>name!=='schedules'))throw Error('Only sample schedule writes allowed');
  const changes=body.changes.schedules;if(changes){snapshot.schedules=snapshot.schedules.filter(row=>!changes.remove.includes(row.id)&&!changes.put.some(next=>next.id===row.id)).concat(changes.put);}
  Object.assign(snapshot.sequences,body.sequences);revision++;return Response.json({revision});
 }
 if(url.pathname.endsWith('/study/calendar')){calendarCalls++;const date=url.searchParams.get('start');if(delay)await new Promise(resolve=>setTimeout(resolve,delay));if(fail&&calendarCalls===1)return Response.json({error:'样例网络暂时中断'},{status:503});return Response.json({connected:true,events:[{date,title:courseTitle+' '+date,start_time:'10:10',end_time:'12:00',place:'样例教学楼',room:'216'}]});}
 if(url.pathname.endsWith('/assistant')&&method==='GET')return Response.json({configured:true,tools:[]});
 throw Error('Fixture endpoint unavailable '+url.pathname);
};
const repo=await import('../src/repo.js');await repo.load();const router=await import('../src/router.js');await router.start(document.getElementById('app'));document.documentElement.dataset.fixture='ready';
