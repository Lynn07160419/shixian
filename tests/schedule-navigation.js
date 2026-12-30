const frame=document.querySelector('iframe'),results=[];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(check){for(let n=0;n<250;n++){if(check())return;await sleep(20);}throw Error('等待超时');}
const doc=()=>frame.contentDocument;
const exact=(selector,text)=>[...doc().querySelectorAll(selector)].find(node=>node.textContent===text);
const hash=()=>frame.contentWindow.location.hash;
async function open(route,query=''){
 const nonce=crypto.randomUUID();frame.src='./schedule-navigation-fixture.html?run='+nonce+'&'+query+'#'+route;
 await wait(()=>frame.contentWindow.location.search.includes(nonce)&&doc()?.documentElement?.dataset.fixture==='ready');
}
async function check(name,run){const li=document.createElement('li');document.querySelector('#results').append(li);try{const detail=await run();results.push({name,pass:true,detail});li.className='pass';li.textContent='通过 · '+name+(detail?' · '+detail:'');}catch(error){results.push({name,pass:false,error:error.message});li.className='fail';li.textContent='不顺 · '+name+' · '+error.message;}}
const assert=(value,message)=>{if(!value)throw Error(message);};
await check('无任务安排时显示课程，来回保留日期',async()=>{
 await open('/schedules?date=2026-12-11');await wait(()=>doc().querySelector('.schedule-table'));
 assert(doc().querySelector('.schedule-table').textContent.includes('2026-12-11'),'未显示选择日课程');
 exact('a','课表').click();await wait(()=>doc().querySelector('.timetable-page'));
 assert(doc().querySelector('input[type=date]').value==='2026-12-11','课表日期丢失');
 exact('button','返回').click();await wait(()=>doc().querySelector('.schedule-page'));
 assert(hash().includes('date=2026-12-11'),'返回日期丢失');
 assert(doc().documentElement.scrollWidth<=doc().documentElement.clientWidth,'390px 横向溢出');
});
await check('直接打开课表后返回该日安排表',async()=>{
 await open('/timetable?date=2026-12-11');exact('button','返回').click();await sleep(80);
 assert(hash().startsWith('#/schedules?date=2026-12-11'),'实际返回 '+hash());
});
await check('慢网进入课表立即出现课表页和加载状态',async()=>{
 await open('/schedules?date=2026-12-11','delay=700');exact('a','课表').click();await sleep(100);
 assert(doc().querySelector('.timetable-page'),'URL 已到 '+hash()+'，仍停留在安排表');
 assert(doc().body.textContent.includes('正在读取课表'),'没有可见加载状态');
 await wait(()=>doc().querySelector('.timetable-event'));
});
await check('课表失败后可就地重试',async()=>{
 await open('/schedules?date=2026-12-11','fail=1');await wait(()=>exact('button','重新读取课表'));
 exact('button','重新读取课表').click();await wait(()=>doc().querySelector('.schedule-table'));
 assert(!doc().querySelector('.schedule-busy').textContent.includes('样例网络暂时中断')||doc().querySelector('.schedule-busy').hidden,'重试后错误未收起');
});
await check('勾选保存后异步课表刷新不丢键盘焦点',async()=>{
 await open('/schedules?date=2026-12-10','delay=350');await wait(()=>doc().querySelector('.schedule-table').textContent.includes('样例课程'));
 const box=doc().querySelector('[data-schedule-item="0"]');box.focus();box.click();
 await wait(()=>doc().querySelector('[data-schedule-item="0"]')?.getAttribute('aria-checked')==='true');
 await sleep(500);
 assert(doc().activeElement.matches('[data-schedule-item="0"]'),'焦点变成 '+doc().activeElement.tagName);
});
await check('切回安排表会重新读取已改变的课表',async()=>{
 await open('/schedules?date=2026-12-11');await wait(()=>doc().querySelector('.schedule-table'));
 frame.contentWindow.dispatchEvent(new CustomEvent('fixture:course-title',{detail:'已更新课程'}));frame.contentWindow.dispatchEvent(new Event('focus'));await sleep(100);
 assert(doc().querySelector('.schedule-table').textContent.includes('已更新课程'),'仍显示旧课表');
});
await check('异步课表更新不抢走已经移到日期控件的焦点',async()=>{
 await open('/schedules?date=2026-12-10','delay=350');await wait(()=>doc().querySelector('.schedule-table').textContent.includes('样例课程'));
 const box=doc().querySelector('[data-schedule-item="0"]');box.focus();box.click();
 await wait(()=>doc().querySelector('[data-schedule-item="0"]')?.getAttribute('aria-checked')==='true');
 const picker=doc().querySelector('.schedule-dates button');picker.focus();await sleep(500);
 assert(doc().activeElement===picker,'已移动的焦点被抢回安排表');
});
await check('课表转 AI 后返回保留当前日期并重新读取',async()=>{
 await open('/timetable?date=2026-12-11');exact('button','和 AI 调整课表').click();await wait(()=>doc().querySelector('.assistant-page'));
 assert(doc().querySelector('textarea').value.includes('2026-12-11'),'交给 AI 的日期丢失');
 frame.contentWindow.dispatchEvent(new CustomEvent('fixture:course-title',{detail:'已更新课程'}));exact('button','返回').click();await wait(()=>doc().querySelector('.timetable-page'));
 await wait(()=>doc().querySelector('.timetable-event')?.textContent.includes('已更新课程'));
 assert(doc().querySelector('input[type=date]').value==='2026-12-11','从 AI 返回日期丢失');assert(doc().body.textContent.includes('已更新课程'),'从 AI 返回课表未重新读取');
});
await check('课表改到另一日再返回保留来时上下文',async()=>{
 await open('/schedules?date=2026-12-10');exact('a','课表').click();await wait(()=>doc().querySelector('.timetable-page'));
 const date=doc().querySelector('input[type=date]');date.value='2026-12-11';date.dispatchEvent(new Event('change',{bubbles:true}));await sleep(50);exact('button','返回').click();await wait(()=>doc().querySelector('.schedule-page'));
 assert(hash().includes('date=2026-12-10'),'未保留来时安排上下文');return '返回12月10日是浏览历史语义，不判为 bug';
});
document.querySelector('#summary').textContent=results.filter(row=>row.pass).length+' / '+results.length+' 通过';const output=document.createElement('pre');output.id='test-results';output.hidden=true;output.textContent=JSON.stringify(results);document.body.append(output);
