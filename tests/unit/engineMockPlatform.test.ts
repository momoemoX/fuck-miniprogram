import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';
let browser: Browser;let page: Page;
beforeAll(async()=>{browser=await launchBrowser();});
beforeEach(async()=>{page=await openRuntime(browser,{'pages/home/index':{definition:'Page({})',template:'<view/>'}});});
afterEach(async()=>{await page?.close();});afterAll(async()=>{await browser?.close();});
const fulfill=async()=>{await page.route('https://api.test/**',route=>route.fulfill({contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:'{"real":true}'}));};
describe('网络 mock helper',()=>{
  it('命中路由返回 fixture 并记录请求，未命中透传真实网络',async()=>{
    await fulfill();
    expect(await page.evaluate(async()=>{const w=window as any;const req=(o:any)=>new Promise<any>((res,rej)=>w.wx.request({...o,success:res,fail:rej}));const mock=w.__FMP__.createMockPlatform({routes:[{match:'POST https://api.test/code2session',response:{data:{openid:'o-1'}}}]});mock.install();const hit=await req({url:'https://api.test/code2session',method:'POST',data:{code:'c'}});const miss=await req({url:'https://api.test/other'});return [hit.data.openid,hit.statusCode,hit.header,miss.data.real,mock.calls.map((c:any)=>c.method+' '+c.url)];})).toEqual(['o-1',200,{},true,['POST https://api.test/code2session','GET https://api.test/other']]);
  });
  it('路径、RegExp 与判定函数三种匹配都生效',async()=>{
    await fulfill();
    expect(await page.evaluate(async()=>{const w=window as any;const req=(o:any)=>new Promise<any>((res,rej)=>w.wx.request({...o,success:res,fail:rej}));const mock=w.__FMP__.createMockPlatform({routes:[{match:'/path?a=1',response:{data:'path'}},{match:/^https:\/\/api\.test\/re/,response:{data:'regexp'}},{match:(evt:any)=>evt.data?.tag==='fn',response:{data:'fn'}}]});mock.install();return [(await req({url:'https://api.test/path?a=1'})).data,(await req({url:'https://api.test/path?a=2'})).data.real,(await req({url:'https://api.test/regexp'})).data,(await req({url:'https://api.test/any',method:'POST',data:{tag:'fn'}})).data];})).toEqual(['path',true,'regexp','fn']);
  });
  it('路由给出 error 时只走 fail 与 complete',async()=>{
    await fulfill();
    expect(await page.evaluate(async()=>{const w=window as any;const mock=w.__FMP__.createMockPlatform({routes:[{match:'/boom',error:{errMsg:'cancel'}}]});mock.install();const order:string[]=[];await new Promise<void>(r=>w.wx.request({url:'https://api.test/boom',success:()=>order.push('success'),fail:(e:any)=>{order.push(e.errMsg);r();},complete:()=>order.push('complete')}));return order;})).toEqual(['request:fail cancel','complete']);
  });
  it('passthrough 为 false 时未命中直接失败',async()=>{
    await fulfill();
    expect(await page.evaluate(async()=>{const w=window as any;const mock=w.__FMP__.createMockPlatform({passthrough:false,routes:[{match:'/known',response:{data:'ok'}}]});mock.install();try{await new Promise<any>((res,rej)=>w.wx.request({url:'https://api.test/unknown',success:res,fail:rej}));return 'resolved';}catch(error:any){return error.errMsg;}})).toBe('request:fail mock: no route for GET https://api.test/unknown');
  });
  it('teardown 后回到真实网络，reset 清空路由与调用记录',async()=>{
    await fulfill();
    expect(await page.evaluate(async()=>{const w=window as any;const req=(o:any)=>new Promise<any>((res,rej)=>w.wx.request({...o,success:res,fail:rej}));const mock=w.__FMP__.createMockPlatform({routes:[{match:'/a',response:{data:'mocked'}}]});mock.install();const hit=await req({url:'https://api.test/a'});mock.teardown();const real=await req({url:'https://api.test/a'});mock.reset([{match:'/b',response:{data:'b'}}]);mock.install();const next=await req({url:'https://api.test/b'});return [hit.data,real.data.real,next.data,mock.calls.length,mock.manager?true:false];})).toEqual(['mocked',true,'b',1,true]);
  });
  it('delay 命中后延迟返回，模拟真实网络时序',async()=>{
    await fulfill();
    expect(await page.evaluate(async()=>{const w=window as any;const mock=w.__FMP__.createMockPlatform({routes:[{match:'/slow',delay:150,response:{data:'slow'}}]});mock.install();const start=Date.now();const res=await new Promise<any>((res,rej)=>w.wx.request({url:'https://api.test/slow',success:res,fail:rej}));return [res.data,Date.now()-start>=120];})).toEqual(['slow',true]);
  });
  it('restartMiniProgram 销毁拦截，重新 install 后恢复',async()=>{
    await fulfill();
    expect(await page.evaluate(async()=>{const w=window as any;const req=(o:any)=>new Promise<any>((res,rej)=>w.wx.request({...o,success:res,fail:rej}));const mock=w.__FMP__.createMockPlatform({routes:[{match:'/a',response:{data:'mocked'}}]});mock.install();const before=await req({url:'https://api.test/a'});await w.wx.restartMiniProgram({});const stale=await req({url:'https://api.test/a'});mock.install();const after=await req({url:'https://api.test/a'});return [before.data,stale.data.real,after.data];})).toEqual(['mocked',true,'mocked']);
  });
});
