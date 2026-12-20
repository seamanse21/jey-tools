// 한 번 열어 두면 인터넷이 없어도 앱이 열리게 하는 캐시. 사용자 기록은 여기에 없고 localStorage 에만 있다.
const CACHE = "dtdp-v3";
const FILES = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg", "./icon-180.png", "./icon-192.png", "./icon-512.png"];
self.addEventListener("install", e=>{
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()));
});
self.addEventListener("activate", e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
// 캐시를 먼저 보여 주고, 뒤에서 새 파일을 받아 다음 실행부터 반영한다.
self.addEventListener("fetch", e=>{
  if(e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c=>{
    const hit = await c.match(e.request, {ignoreSearch:true});
    const net = fetch(e.request).then(r=>{ if(r && r.ok) c.put(e.request, r.clone()); return r; }).catch(()=>hit);
    return hit || net;
  }));
});
