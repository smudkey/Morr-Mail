const name='nas-shell-v1'
self.addEventListener('install',e=>e.waitUntil((async()=>{
 const cache=await caches.open(name)
 const html=await fetch('/',{cache:'no-cache'})
 const text=await html.clone().text()
 await cache.put('/',html)
 await cache.addAll(['/logo.svg','/orb.webp','/wave.webp','/20.jpg','/manifest.webmanifest',...Array.from(text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g),x=>x[1])])
 await self.skipWaiting()
})()))
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))
self.addEventListener('fetch',e=>{
 const url=new URL(e.request.url)
 if(url.origin!==location.origin||url.pathname.startsWith('/api/')||url.pathname.startsWith('/oauth/')||url.pathname==='/ranker.json'||e.request.method!=='GET')return
 e.respondWith((async()=>{
 const cache=await caches.open(name)
 try{
 const res=await fetch(e.request)
 if(res.ok)await cache.put(e.request,res.clone())
 return res
 }catch{return (await cache.match(e.request))||(e.request.mode==='navigate'?await cache.match('/'):Response.error())}
 })())
})

self.addEventListener('notificationclick',event=>{
 const notice=event.notification, data=notice.data
 if(!notice.tag.startsWith("nas-incoming-")||!data?.mail)return
 notice.close()
 const action=["reply","archive"].includes(event.action)?event.action:"open"
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window"})
  const app=windows.find(x=>new URL(x.url).pathname==="/")
  if(app){
   app.postMessage({kind:"nas-notice",action,mail:data.mail,rev:data.rev})
   await app.focus()
  }else await self.clients.openWindow("/#notice="+encodeURIComponent(data.mail)+":"+data.rev+":"+action)
 })())
})

self.addEventListener("push",event=>{
 event.waitUntil(self.registration.showNotification("NAS Mail",{body:"有新动态，请打开应用查看",tag:"nas-incoming-background",icon:"/logo.svg"}))
})
self.addEventListener("notificationclick",event=>{
 if(event.notification.tag!=="nas-incoming-background")return
 event.notification.close()
 event.waitUntil(self.clients.openWindow("/#notifications"))
})
