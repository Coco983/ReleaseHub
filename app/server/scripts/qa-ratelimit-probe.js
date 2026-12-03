/** QA 专用：限流器窗口重置行为探针 */
const m = await import('../src/security.js');
const lim = m.createRateLimiter({ windowMs: 1000, max: 3 });
const mk = (ip) => ({ ip, baseUrl: '', path: '/x', headers: {}, socket: {} });
const res = () => ({ statusCode: 200, headers: {}, body: null, setHeader(k,v){this.headers[k]=v;}, status(c){this.statusCode=c;return this;}, json(b){this.body=b;return this;} });
let r = res(); lim(mk('1.1.1.1'), r, ()=>{});
console.log('第1次: status=' + r.statusCode);
for (let i=0;i<3;i++){ r=res(); lim(mk('1.1.1.1'), r, ()=>{}); console.log('第'+(i+2)+'次: status='+r.statusCode+' retryAfter='+(r.body?.data?.retryAfter)); }
await new Promise(res=>setTimeout(res,1200));
r = res(); lim(mk('1.1.1.1'), r, ()=>{});
console.log('窗口过期后再次请求: status=' + r.statusCode + ' retryAfter=' + (r.body?.data?.retryAfter) + '  ← 期望 200（窗口应重置）');
